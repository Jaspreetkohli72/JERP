'use server';

import { supabase } from '@/lib/supabase';
import { revalidatePath, unstable_noStore as noStore } from 'next/cache';
import fs from 'fs';
import path from 'path';
import {
    getActiveStaffKioskList,
    getTodayIST,
    formatTimeIST,
    calculateAttendanceDetailsFromHours,
    calculateCumulativeWorkedHours,
    getPunchesForDate,
    recordPunchEvent,
    syncStaffAttendanceOnPunch,
    updatePunchInCache,
    updateStaffInCache,
    addStaffToCache,
    invalidateKioskCache,
    syncStaffPunchesFromAttendance,
    PunchRecord
} from '@/lib/kiosk';
import { isStaffVisibleInMonthCalendar, isDateAfterTermination } from '@/lib/attendanceUtils';

function loadBackupJson<T>(filename: string, fallback: T): T {
    try {
        const filePath = path.join(process.cwd(), 'backups', 'latest', filename);
        if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, 'utf-8');
            return JSON.parse(raw);
        }
    } catch (e) {
        console.warn(`Failed to read backup ${filename}:`, e);
    }
    return fallback;
}

export async function getStaffStats() {
    noStore();
    let staffList: any[] = [];
    let attendance: any[] = [];
    let allStaffAdvances: any[] = [];
    let settings: any = {};

    let todayPunches: PunchRecord[] = [];
    const today = getTodayIST();

    try {
        // 1. Fetch Staff, Attendance, Advances, Settings, and Today's Punches in a SINGLE parallel batch
        const [staffRes, attendanceRes, advancesRes, settingsRes, punchesRes] = await Promise.all([
            supabase.from('staff').select('*').order('created_at', { ascending: false }),
            supabase.from('staff_attendance').select('*'),
            supabase.from('staff_advances').select('*'),
            supabase.from('settings').select('*').limit(1),
            supabase.from('staff_punches').select('*').eq('date', today).order('punched_at', { ascending: true })
        ]);

        if (staffRes.data && staffRes.data.length > 0) staffList = staffRes.data;
        if (attendanceRes.data && attendanceRes.data.length > 0) attendance = attendanceRes.data;
        if (advancesRes.data && advancesRes.data.length > 0) allStaffAdvances = advancesRes.data;
        if (settingsRes.data && settingsRes.data.length > 0) settings = settingsRes.data[0];
        if (punchesRes.data && punchesRes.data.length > 0) todayPunches = punchesRes.data;
    } catch (e: any) {
        console.warn("getStaffStats Supabase query warning:", e?.message || e);
    }

    // Fallback to local snapshot if database is paused or empty
    if (staffList.length === 0) {
        staffList = loadBackupJson('staff.json', []);
    }
    if (attendance.length === 0) {
        attendance = loadBackupJson('staff_attendance.json', []);
    }
    if (allStaffAdvances.length === 0) {
        allStaffAdvances = loadBackupJson('staff_advances.json', []);
    }
    if (!settings || Object.keys(settings).length === 0) {
        const settingsArr = loadBackupJson<any[]>('settings.json', [{}]);
        settings = Array.isArray(settingsArr) ? settingsArr[0] : settingsArr;
    }

    // Compute live Kiosk punch state for today without firing duplicate queries
    const kioskStatusMap = new Map<string, { clockedIn: boolean; since: string | null }>();
    const punchesByStaff = new Map<number, PunchRecord[]>();
    for (const p of todayPunches) {
        const list = punchesByStaff.get(p.staff_id) || [];
        list.push(p);
        punchesByStaff.set(p.staff_id, list);
    }

    const todayAttByStaff = new Map<number, any>();
    for (const a of attendance) {
        if (a.date === today) {
            todayAttByStaff.set(Number(a.staff_id), a);
        }
    }

    for (const s of staffList) {
        const staffIdNum = Number(s.id);
        const sPunches = punchesByStaff.get(staffIdNum) || [];
        sPunches.sort((a, b) => new Date(a.punched_at).getTime() - new Date(b.punched_at).getTime());
        const att = todayAttByStaff.get(staffIdNum);

        let isClockedIn = false;
        let sinceTime: string | null = null;

        if (att?.punch_in) {
            if (!att.punch_out) {
                isClockedIn = true;
                sinceTime = formatTimeIST(att.punch_in);
            } else {
                isClockedIn = false;
                sinceTime = null;
            }
        } else if (sPunches.length > 0) {
            const latestPunch = sPunches[sPunches.length - 1];
            isClockedIn = latestPunch.punch_type === 'IN';
            sinceTime = isClockedIn ? formatTimeIST(latestPunch.punched_at) : null;
        }

        kioskStatusMap.set(String(s.id), { clockedIn: isClockedIn, since: sinceTime });
    }

    try {
        // 2. Calculate Payroll Logic (Ported from FinanceContext)
        const staffWithPay = staffList.map(staff => {
            const kioskStatus = kioskStatusMap.get(String(staff.id)) || { clockedIn: false, since: null };
            // Find latest settlement date
            let latestSettleDate = '';
            let paymentDate = '';
            allStaffAdvances.forEach(adv => {
                if (String(adv.staff_id) === String(staff.id) && adv.notes) {
                    const match = adv.notes.match(/Account Settlement up to\s*:?\s*(\d{4}-\d{2}-\d{2})/i);
                    if (match) {
                        const dStr = match[1];
                        if (dStr > latestSettleDate) {
                            latestSettleDate = dStr;
                            paymentDate = adv.date;
                        }
                    }
                }
            });

            // Attendance
            const staffAttendance = attendance.filter(a =>
                String(a.staff_id) === String(staff.id) &&
                (!paymentDate || a.date > paymentDate)
            );

            const is2xOvertime = (status?: string | null, workDone?: string | null) => {
                if (status && status.includes('2')) return true;
                if (workDone && /\[2x\s*OT\]|\[OT:2\]|\[2x\]|\(2x\s*OT\)/i.test(workDone)) return true;
                return false;
            };

            const getStatusMultiplier = (status?: string | null, workDone?: string | null) => {
                if (!status) return 0;
                if (status === 'Present') return 1.0;
                if (status === 'Half-Day' || status === 'Half Day') return 0.5;
                if (status === 'Overtime' || status.startsWith('Overtime')) {
                    return is2xOvertime(status, workDone) ? 2.0 : 1.5;
                }
                return 0;
            };

            let daysPresentMe = 0;
            let halfDaysMe = 0;
            let overtimeDaysMe = 0;
            let totalDaysMe = 0;

            let daysPresentPapa = 0;
            let halfDaysPapa = 0;
            let overtimeDaysPapa = 0;
            let totalDaysPapa = 0;

            staffAttendance.forEach(a => {
                if (a.worked_for === 'Me' || a.worked_for === 'Both' || !a.worked_for) {
                    if (a.status === 'Present') daysPresentMe++;
                    else if (a.status === 'Half-Day' || a.status === 'Half Day') halfDaysMe++;
                    else if (a.status === 'Overtime' || a.status?.startsWith('Overtime')) overtimeDaysMe++;
                    totalDaysMe += getStatusMultiplier(a.status, a.work_done);
                }
                if (a.worked_for === 'Papa' || a.worked_for === 'Both') {
                    if (a.status_papa === 'Present') daysPresentPapa++;
                    else if (a.status_papa === 'Half-Day' || a.status_papa === 'Half Day') halfDaysPapa++;
                    else if (a.status_papa === 'Overtime' || a.status_papa?.startsWith('Overtime')) overtimeDaysPapa++;
                    totalDaysPapa += getStatusMultiplier(a.status_papa, a.work_done);
                }
            });

            const daysPresent = daysPresentMe + daysPresentPapa;
            const halfDays = halfDaysMe + halfDaysPapa;
            const overtimeDays = overtimeDaysMe + overtimeDaysPapa;

            const totalDays = totalDaysMe + totalDaysPapa;
            const salaryDays = totalDays;
            const salaryAccrued = salaryDays * (Number(staff.salary) || 0);

            // Advances
            const staffAdvances = allStaffAdvances.filter(adv =>
                String(adv.staff_id) === String(staff.id) &&
                (!paymentDate || adv.date > paymentDate) &&
                !(adv.notes && /Account Settlement up to/i.test(adv.notes))
            );
            const totalAdvances = staffAdvances.reduce((sum, adv) => sum + Number(adv.amount), 0);
            const netPayable = salaryAccrued - totalAdvances;

            return {
                ...staff,
                kioskStatus,
                attendanceStats: {
                    daysPresent,
                    halfDays,
                    overtimeDays,
                    totalDays
                },
                financials: {
                    salaryAccrued,
                    totalAdvances,
                    netPayable
                }
            };
        });

        // Sort active staff first (A-Z), followed by inactive staff (A-Z)
        const isStaffActive = (s: any) => !s.status?.startsWith('Terminated') && !s.status?.startsWith('On Leave');
        staffWithPay.sort((a, b) => {
            const aActive = isStaffActive(a);
            const bActive = isStaffActive(b);
            if (aActive && !bActive) return -1;
            if (!aActive && bActive) return 1;
            return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
        });

        return {
            staffList,
            staffWithPay,
            settings
        };
    } catch (e: any) {
        console.warn("getStaffStats calculation error:", e?.message || e);
        return {
            staffList,
            staffWithPay: [],
            settings
        };
    }
}

export async function addStaff(payload: any) {
    try {
        const { data, error } = await supabase
            .from('staff')
            .insert([payload])
            .select()
            .single();

        if (error) {
            console.error('Add Staff Error:', error);
            return { success: false, error: error.message };
        }

        // Sync local backup
        try {
            const staffPath = path.join(process.cwd(), 'backups', 'latest', 'staff.json');
            if (fs.existsSync(staffPath)) {
                const localStaff = JSON.parse(fs.readFileSync(staffPath, 'utf-8'));
                localStaff.push(data);
                fs.writeFileSync(staffPath, JSON.stringify(localStaff, null, 2), 'utf-8');
            }
        } catch (backupErr) {
            console.warn('[Add Staff] Backup sync warning:', backupErr);
        }

        addStaffToCache(data);
        invalidateKioskCache();
        revalidatePath('/staff');
        return { success: true, data };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
}

export async function getMonthlyAttendance(monthStr?: string) {
    noStore();
    const date = monthStr ? new Date(`${monthStr}-01`) : new Date();
    const year = date.getFullYear();
    const month = date.getMonth();

    const startDate = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(year, month + 1, 0).getDate();
    const endDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    let staffList: any[] = [];
    let attendance: any[] = [];

    try {
        const [staffRes, attendanceRes] = await Promise.all([
            supabase.from('staff').select('*').order('name'),
            supabase.from('staff_attendance')
                .select('*')
                .gte('date', startDate)
                .lte('date', endDate)
        ]);

        if (staffRes.data && staffRes.data.length > 0) staffList = staffRes.data;
        if (attendanceRes.data && attendanceRes.data.length > 0) attendance = attendanceRes.data;
    } catch (e: any) {
        console.warn("getMonthlyAttendance Supabase query warning:", e?.message || e);
    }

    if (staffList.length === 0) {
        staffList = loadBackupJson('staff.json', []);
    }
    if (attendance.length === 0) {
        const allAtt = loadBackupJson<any[]>('staff_attendance.json', []);
        attendance = allAtt.filter((a: any) => a.date >= startDate && a.date <= endDate);
    }

    return {
        staffList: staffList.filter((s: any) => isStaffVisibleInMonthCalendar(s, attendance)),
        attendance,
        queryMonth: `${year}-${String(month + 1).padStart(2, '0')}`
    };
}

export async function updateStaffAction(id: string | number, updates: any) {
    try {
        const targetId = !isNaN(Number(id)) ? Number(id) : id;
        const { error } = await supabase.from('staff').update(updates).eq('id', targetId);
        if (error) throw error;

        // Sync local backup
        try {
            const staffPath = path.join(process.cwd(), 'backups', 'latest', 'staff.json');
            if (fs.existsSync(staffPath)) {
                const localStaff = JSON.parse(fs.readFileSync(staffPath, 'utf-8'));
                const idx = localStaff.findIndex((s: any) => String(s.id) === String(targetId));
                if (idx >= 0) {
                    localStaff[idx] = { ...localStaff[idx], ...updates };
                    fs.writeFileSync(staffPath, JSON.stringify(localStaff, null, 2), 'utf-8');
                }
            }
        } catch (backupErr) {
            console.warn('[Update Staff] Backup sync warning:', backupErr);
        }

        updateStaffInCache(Number(targetId), updates);
        invalidateKioskCache();

        revalidatePath('/staff');
        revalidatePath('/staff/attendance');
        revalidatePath('/staff/calendar');
        revalidatePath(`/staff/${id}`);
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function deleteStaffAction(id: string | number) {
    try {
        const { error } = await supabase.from('staff').delete().eq('id', id);
        if (error) throw error;

        // Sync local backup
        try {
            const staffPath = path.join(process.cwd(), 'backups', 'latest', 'staff.json');
            if (fs.existsSync(staffPath)) {
                const localStaff = JSON.parse(fs.readFileSync(staffPath, 'utf-8'));
                const filtered = localStaff.filter((s: any) => String(s.id) !== String(id));
                fs.writeFileSync(staffPath, JSON.stringify(filtered, null, 2), 'utf-8');
            }
        } catch (backupErr) {
            console.warn('[Delete Staff] Backup sync warning:', backupErr);
        }

        invalidateKioskCache();
        revalidatePath('/staff');
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

async function syncBatchPunchesForDateWeb(
    dateStr: string,
    items: Array<{ staff_id: number; punch_in?: string | null; punch_out?: string | null }>
): Promise<void> {
    if (!items || items.length === 0) return;

    const sameInstant = (a?: string | null, b?: string | null) => {
        if (!a || !b) return false;
        const t1 = new Date(a).getTime();
        const t2 = new Date(b).getTime();
        return !isNaN(t1) && !isNaN(t2) && t1 === t2;
    };

    try {
        const today = getTodayIST();
        const staffIds = Array.from(new Set(items.map(i => Number(i.staff_id)).filter(n => !isNaN(n))));
        if (staffIds.length === 0) return;

        const { data: existingPunches, error: fetchErr } = await supabase
            .from('staff_punches')
            .select('id, staff_id, punch_type, punched_at')
            .eq('date', dateStr)
            .in('staff_id', staffIds)
            .order('punched_at', { ascending: true });

        if (fetchErr) {
            console.warn('[Attendance Action] Batch punch fetch warning:', fetchErr.message);
            return;
        }

        const punchesByKey = new Map<string, Array<{ id: any; punched_at: string }>>();
        for (const p of (existingPunches || [])) {
            const key = `${Number(p.staff_id)}_${p.punch_type}`;
            const list = punchesByKey.get(key) || [];
            list.push(p);
            punchesByKey.set(key, list);
        }

        const idsToDelete: any[] = [];
        const inserts: PunchRecord[] = [];
        const updates: Array<{ id: any; punched_at: string }> = [];

        for (const item of items) {
            const staffId = Number(item.staff_id);
            if (isNaN(staffId)) continue;

            const existingIn = punchesByKey.get(`${staffId}_IN`) || [];
            if (item.punch_in) {
                if (existingIn.length > 0) {
                    if (!sameInstant(existingIn[0].punched_at, item.punch_in)) {
                        updates.push({ id: existingIn[0].id, punched_at: item.punch_in });
                    }
                } else {
                    inserts.push({ staff_id: staffId, punch_type: 'IN', punched_at: item.punch_in, date: dateStr });
                }
            } else if (item.punch_in === null && existingIn.length > 0) {
                existingIn.forEach(p => idsToDelete.push(p.id));
            }

            const existingOut = punchesByKey.get(`${staffId}_OUT`) || [];
            if (item.punch_out) {
                if (existingOut.length > 0) {
                    const latestOut = existingOut[existingOut.length - 1];
                    if (!sameInstant(latestOut.punched_at, item.punch_out)) {
                        updates.push({ id: latestOut.id, punched_at: item.punch_out });
                    }
                } else {
                    inserts.push({ staff_id: staffId, punch_type: 'OUT', punched_at: item.punch_out, date: dateStr });
                }
            } else if (item.punch_out === null && existingOut.length > 0) {
                existingOut.forEach(p => idsToDelete.push(p.id));
            }

            if (dateStr === today) {
                const isClockedIn = !!item.punch_in && !item.punch_out;
                const sinceTime = isClockedIn ? formatTimeIST(item.punch_in!) : null;
                updatePunchInCache(staffId, isClockedIn, sinceTime);
            }
        }

        const ops: Promise<any>[] = [];
        if (idsToDelete.length > 0) {
            ops.push(Promise.resolve(supabase.from('staff_punches').delete().in('id', idsToDelete)));
        }
        if (inserts.length > 0) {
            ops.push(Promise.resolve(supabase.from('staff_punches').insert(inserts)));
        }
        for (const u of updates) {
            ops.push(Promise.resolve(supabase.from('staff_punches').update({ punched_at: u.punched_at }).eq('id', u.id)));
        }

        if (ops.length > 0) {
            await Promise.all(ops);
        }
    } catch (e) {
        console.warn('[Attendance Action] syncBatchPunchesForDateWeb warning:', e);
    }
}

export async function submitDailyAttendanceAction(date: string, records: any[]) {
    try {
        const normalizeDbStatus = (status?: string | null) => {
            if (!status) return 'Absent';
            if (status.startsWith('Overtime')) return 'Overtime';
            if (status === 'Half Day') return 'Half-Day';
            return status;
        };

        const upsertData = records.map(r => ({
            staff_id: parseInt(r.staff_id),
            date: date,
            status: normalizeDbStatus(r.status),
            worked_for: r.worked_for !== undefined ? r.worked_for : 'Me',
            work_done: (r.work_done || '').replace(/🕒?\s*In:\s*\d{1,2}:\d{2}\s*(?:AM|PM)?(?:\s*\|\s*Out:\s*\d{1,2}:\d{2}\s*(?:AM|PM)?)?/gi, '').trim(),
            status_papa: normalizeDbStatus(r.status_papa),
            punch_in: r.punch_in || null,
            punch_out: r.punch_out || null
        }));

        let data = null;
        try {
            const res = await supabase.from('staff_attendance').upsert(upsertData, { onConflict: 'staff_id,date' }).select();
            if (res.error) console.warn('[Attendance Action] Supabase upsert warning:', res.error.message);
            else data = res.data;
        } catch (dbErr) {
            console.warn('[Attendance Action] Supabase upsert exception:', dbErr);
        }

        // Also update local backup snapshot (local dev only)
        if (!process.env.VERCEL) {
            try {
                const filePath = path.join(process.cwd(), 'backups', 'latest', 'staff_attendance.json');
                if (fs.existsSync(filePath)) {
                    const local = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                    upsertData.forEach(item => {
                        const idx = local.findIndex((a: any) => Number(a.staff_id) === Number(item.staff_id) && a.date === date);
                        if (idx >= 0) {
                            local[idx] = { ...local[idx], ...item };
                        } else {
                            local.push({ id: `local-${Date.now()}-${item.staff_id}`, ...item, created_at: new Date().toISOString() });
                        }
                    });
                    fs.writeFileSync(filePath, JSON.stringify(local, null, 2), 'utf-8');
                }
            } catch (backupErr) {
                console.warn('[Attendance Action] Backup write error:', backupErr);
            }
        }

        // Batch-sync staff_punches table and in-memory kiosk status in 1-2 parallel queries
        await syncBatchPunchesForDateWeb(date, upsertData);
        invalidateKioskCache();
        revalidatePath('/staff');
        revalidatePath('/staff/attendance');
        revalidatePath('/staff/calendar');
        revalidatePath('/staff/[id]', 'page');
        
        return { success: true, data: data || upsertData };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function clearDailyAttendanceAction(date: string) {
    try {
        const { error } = await supabase.from('staff_attendance').delete().eq('date', date);
        if (error) throw error;

        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function markUnfilledAbsentForMonthAction(monthStr: string) {
    try {
        if (!monthStr || !/^\d{4}-\d{2}$/.test(monthStr)) {
            return { success: false, error: 'Invalid month format. Expected YYYY-MM.' };
        }

        const [yearNum, monthNum] = monthStr.split('-').map(Number);
        const startDate = `${monthStr}-01`;
        const lastDayOfMonth = new Date(yearNum, monthNum, 0).getDate();
        const monthEnd = `${monthStr}-${String(lastDayOfMonth).padStart(2, '0')}`;

        // Strictly cap at yesterday (IST) so today and future days are never auto-marked Absent
        const todayIST = getTodayIST();
        const [ty, tm, td] = todayIST.split('-').map(Number);
        const yesterdayIST = new Date(Date.UTC(ty, tm - 1, td - 1)).toISOString().split('T')[0];
        const effectiveEndDate = monthEnd <= yesterdayIST ? monthEnd : yesterdayIST;

        if (startDate > effectiveEndDate) {
            return { success: true, insertedCount: 0, affectedStaffCount: 0, data: [] };
        }

        let staffList: any[] = [];
        let existingAttendance: any[] = [];
        let defaultWorkedFor = 'Me';

        try {
            const [staffRes, attendanceRes, settingsRes] = await Promise.all([
                supabase.from('staff').select('id, status'),
                supabase.from('staff_attendance')
                    .select('staff_id, date, status, status_papa, worked_for')
                    .gte('date', startDate)
                    .lte('date', monthEnd),
                supabase.from('settings').select('default_attendance_worked_for').limit(1)
            ]);

            if (staffRes.data && staffRes.data.length > 0) staffList = staffRes.data;
            if (attendanceRes.data) existingAttendance = attendanceRes.data;
            if (settingsRes.data && settingsRes.data.length > 0 && settingsRes.data[0].default_attendance_worked_for) {
                defaultWorkedFor = settingsRes.data[0].default_attendance_worked_for;
            }
        } catch (e: any) {
            console.warn('markUnfilledAbsentForMonthAction Supabase query warning:', e?.message || e);
        }

        if (staffList.length === 0) {
            staffList = loadBackupJson('staff.json', []);
        }
        if (existingAttendance.length === 0) {
            const localAtt = loadBackupJson<any[]>('staff_attendance.json', []);
            existingAttendance = localAtt.filter((a: any) => a.date >= startDate && a.date <= monthEnd);
        }

        const visibleStaff = staffList.filter((s: any) => isStaffVisibleInMonthCalendar(s, existingAttendance));

        const existingKeys = new Set(
            existingAttendance.map((a: any) => `${Number(a.staff_id)}_${a.date}`)
        );

        const maxDay = Number(effectiveEndDate.split('-')[2]);
        const missingRecords: any[] = [];
        const affectedStaffIds = new Set<number>();

        for (const staff of visibleStaff) {
            const staffId = Number(staff.id);
            if (isNaN(staffId)) continue;

            for (let day = 1; day <= maxDay; day++) {
                const dateStr = `${monthStr}-${String(day).padStart(2, '0')}`;
                if (isDateAfterTermination(staff, dateStr)) continue;
                const key = `${staffId}_${dateStr}`;
                if (!existingKeys.has(key)) {
                    missingRecords.push({
                        staff_id: staffId,
                        date: dateStr,
                        status: 'Absent',
                        worked_for: defaultWorkedFor,
                        work_done: '',
                        status_papa: 'Absent',
                        punch_in: null,
                        punch_out: null
                    });
                    affectedStaffIds.add(staffId);
                }
            }
        }

        if (missingRecords.length === 0) {
            return { success: true, insertedCount: 0, affectedStaffCount: 0, data: [] };
        }

        let insertedRows: any[] = [];
        const CHUNK_SIZE = 500;
        for (let i = 0; i < missingRecords.length; i += CHUNK_SIZE) {
            const chunk = missingRecords.slice(i, i + CHUNK_SIZE);
            const { data, error } = await supabase
                .from('staff_attendance')
                .upsert(chunk, { onConflict: 'staff_id,date', ignoreDuplicates: true })
                .select();

            if (error) {
                throw error;
            }
            if (data) {
                insertedRows = insertedRows.concat(data);
            }
        }

        // Sync local backup snapshot if present
        try {
            const filePath = path.join(process.cwd(), 'backups', 'latest', 'staff_attendance.json');
            if (fs.existsSync(filePath)) {
                const local = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                const localKeys = new Set(local.map((a: any) => `${Number(a.staff_id)}_${a.date}`));
                missingRecords.forEach(item => {
                    const key = `${item.staff_id}_${item.date}`;
                    if (!localKeys.has(key)) {
                        local.push({
                            id: `local-${Date.now()}-${item.staff_id}-${item.date}`,
                            ...item,
                            created_at: new Date().toISOString()
                        });
                        localKeys.add(key);
                    }
                });
                fs.writeFileSync(filePath, JSON.stringify(local, null, 2), 'utf-8');
            }
        } catch (backupErr) {
            console.warn('[Mark Unfilled Absent] Backup write warning:', backupErr);
        }

        invalidateKioskCache();
        revalidatePath('/staff');
        revalidatePath('/staff/calendar');
        revalidatePath('/staff/attendance');
        revalidatePath('/staff/[id]', 'page');

        const finalData = insertedRows.length > 0 ? insertedRows : missingRecords;
        return {
            success: true,
            insertedCount: missingRecords.length,
            affectedStaffCount: affectedStaffIds.size,
            data: finalData
        };
    } catch (e: any) {
        console.error('Error in markUnfilledAbsentForMonthAction:', e);
        return { success: false, error: e.message || 'Failed to mark unfilled dates as absent' };
    }
}

export async function updateStaffAdvanceAction(id: string | number, updates: any) {
    try {
        const { error } = await supabase.from('staff_advances').update(updates).eq('id', id);
        if (error) throw error;

        // Update local backup
        try {
            const filePath = path.join(process.cwd(), 'backups', 'latest', 'staff_advances.json');
            if (fs.existsSync(filePath)) {
                const local = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                const idx = local.findIndex((a: any) => String(a.id) === String(id));
                if (idx >= 0) {
                    local[idx] = { ...local[idx], ...updates };
                    fs.writeFileSync(filePath, JSON.stringify(local, null, 2), 'utf-8');
                }
            }
        } catch (backupErr) {
            console.warn('[Staff Advance] Backup update warning:', backupErr);
        }

        revalidatePath('/staff');
        revalidatePath('/staff/[id]', 'page');
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function deleteStaffAdvanceAction(id: string | number) {
    try {
        // 1. Get the staff advance details first
        const { data: advance } = await supabase
            .from('staff_advances')
            .select('*')
            .eq('id', id)
            .maybeSingle();

        if (advance) {
            // 2. Try to get the staff member name to check for linked transaction
            let staffName = '';
            try {
                const { data: staff } = await supabase
                    .from('staff')
                    .select('name')
                    .eq('id', advance.staff_id)
                    .maybeSingle();
                if (staff?.name) staffName = staff.name;
            } catch (staffErr) {
                console.warn('[Delete Advance] Staff lookup warning:', staffErr);
            }

            // 3. Find matching transaction (supporting precise and fallback description)
            try {
                const descriptions = ['Advance to Staff'];
                if (staffName) descriptions.unshift(`Advance to ${staffName}`);

                const { data: txList } = await supabase
                    .from('transactions')
                    .select('*')
                    .eq('amount', advance.amount)
                    .eq('type', 'expense')
                    .eq('transaction_date', advance.date)
                    .in('description', descriptions)
                    .limit(1);

                if (txList && txList.length > 0) {
                    const tx = txList[0];

                    // 4. Revert the wallet balance
                    if (tx.wallet_id) {
                        const { data: wallet } = await supabase
                            .from('wallets')
                            .select('balance')
                            .eq('id', tx.wallet_id)
                            .maybeSingle();

                        if (wallet) {
                            const newBalance = Number(wallet.balance) + Number(tx.amount);
                            await supabase
                                .from('wallets')
                                .update({ balance: newBalance })
                                .eq('id', tx.wallet_id);
                        }
                    }

                    // 5. Delete the transaction
                    await supabase
                        .from('transactions')
                        .delete()
                        .eq('id', tx.id);
                }
            } catch (txErr) {
                console.warn('[Delete Advance] Transaction reversion warning:', txErr);
            }
        }

        // 6. Delete the staff advance from Supabase
        const { error: deleteAdvError } = await supabase
            .from('staff_advances')
            .delete()
            .eq('id', id);

        if (deleteAdvError) throw deleteAdvError;

        // 7. Remove from local backup
        try {
            const filePath = path.join(process.cwd(), 'backups', 'latest', 'staff_advances.json');
            if (fs.existsSync(filePath)) {
                const local = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                const filtered = local.filter((a: any) => String(a.id) !== String(id));
                fs.writeFileSync(filePath, JSON.stringify(filtered, null, 2), 'utf-8');
            }
        } catch (backupErr) {
            console.warn('[Delete Advance] Backup deletion warning:', backupErr);
        }

        revalidatePath('/staff');
        revalidatePath('/staff/[id]', 'page');
        return { success: true };
    } catch (e: any) {
        console.error("Error in deleteStaffAdvanceAction:", e);
        return { success: false, error: e.message };
    }
}

export async function getStaffTodayPunchStatus(staffId: string | number) {
    try {
        const kioskList = await getActiveStaffKioskList();
        const found = kioskList.find(k => String(k.id) === String(staffId));
        return found ? { clockedIn: found.clockedIn, since: found.since } : { clockedIn: false, since: null };
    } catch {
        return { clockedIn: false, since: null };
    }
}

export async function punchStaffAction(staffId: string | number, action: 'IN' | 'OUT') {
    try {
        const numStaffId = parseInt(String(staffId), 10);
        if (isNaN(numStaffId)) {
            return { success: false, error: 'Invalid staff ID' };
        }

        const today = getTodayIST();
        const nowIso = new Date().toISOString();

        // 1. Verify staff exists & active
        let staffData: any = null;
        try {
            const { data } = await supabase.from('staff').select('*').eq('id', numStaffId).maybeSingle();
            if (data) staffData = data;
        } catch (e) {
            console.warn('[punchStaffAction] Staff fetch warning:', e);
        }

        if (!staffData) {
            const localStaffList = loadBackupJson<any[]>('staff.json', []);
            staffData = localStaffList.find((s: any) => Number(s.id) === numStaffId) || null;
        }

        if (!staffData) {
            return { success: false, error: 'Staff member not found' };
        }
        if (staffData.status?.startsWith('Terminated') || staffData.status?.startsWith('On Leave')) {
            return { success: false, error: `Staff member is not active (${staffData.status})` };
        }

        // 2. Query today's punches
        const todayPunches = await getPunchesForDate(today);
        const workerPunches = todayPunches
            .filter((p) => Number(p.staff_id) === numStaffId)
            .sort((a, b) => new Date(a.punched_at).getTime() - new Date(b.punched_at).getTime());

        const latestPunch = workerPunches.length > 0 ? workerPunches[workerPunches.length - 1] : null;
        let isClockedIn = latestPunch?.punch_type === 'IN';

        // Resilient fallback check on staff_attendance if punches table has no record yet
        let existingAtt: any = null;
        if (workerPunches.length === 0) {
            try {
                const { data } = await supabase
                    .from('staff_attendance')
                    .select('*')
                    .eq('staff_id', numStaffId)
                    .eq('date', today)
                    .maybeSingle();
                if (data) existingAtt = data;
            } catch (e) {
                console.warn('[punchStaffAction] Attendance fallback warning:', e);
            }
            if (existingAtt) {
                if (existingAtt.punch_in && !existingAtt.punch_out) {
                    isClockedIn = true;
                } else if (existingAtt.work_done && typeof existingAtt.work_done === 'string') {
                    const inMatch = existingAtt.work_done.match(/In:\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
                    const hasOut = /Out:\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i.test(existingAtt.work_done);
                    if (inMatch && !hasOut) isClockedIn = true;
                }
            }
        }

        if (action === 'IN' && isClockedIn) {
            return { success: false, error: 'Staff is already clocked in' };
        }
        if (action === 'OUT' && !isClockedIn) {
            return { success: false, error: 'Staff is not clocked in' };
        }

        let message = '';
        if (action === 'IN') {
            const newPunch: PunchRecord = {
                staff_id: numStaffId,
                punch_type: 'IN',
                punched_at: nowIso,
                date: today,
            };
            await recordPunchEvent(newPunch);
            await syncStaffAttendanceOnPunch(numStaffId, 'IN', nowIso);
            message = `Clocked IN at ${formatTimeIST(nowIso)}`;
        } else {
            const newPunch: PunchRecord = {
                staff_id: numStaffId,
                punch_type: 'OUT',
                punched_at: nowIso,
                date: today,
            };
            await recordPunchEvent(newPunch);

            // Calculate hours & attendance status
            let totalHours = 0;
            if (workerPunches.length > 0) {
                const allPunchesToday = [...workerPunches, newPunch];
                totalHours = calculateCumulativeWorkedHours(allPunchesToday);
            } else if (existingAtt?.punch_in) {
                totalHours = Math.max(0, (new Date(nowIso).getTime() - new Date(existingAtt.punch_in).getTime()) / (1000 * 3600));
            } else if (existingAtt?.created_at) {
                totalHours = Math.max(0, (new Date(nowIso).getTime() - new Date(existingAtt.created_at).getTime()) / (1000 * 3600));
            }

            const { status: calculatedStatus, otMult } = calculateAttendanceDetailsFromHours(totalHours);
            const inPunches = workerPunches.filter((p) => p.punch_type === 'IN');
            const earliestInIso = inPunches.length > 0 ? inPunches[0].punched_at : (existingAtt?.punch_in || undefined);

            await syncStaffAttendanceOnPunch(numStaffId, 'OUT', nowIso, calculatedStatus, earliestInIso, existingAtt, undefined, otMult === '2');
            message = `Clocked OUT (Total: ${totalHours.toFixed(1)} hrs: ${calculatedStatus === 'Overtime' ? `Overtime (${otMult}x)` : calculatedStatus})`;
        }

        const isClockedInNow = action === 'IN';
        const sinceTimeNow = isClockedInNow ? formatTimeIST(nowIso) : null;
        updatePunchInCache(numStaffId, isClockedInNow, sinceTimeNow);
        invalidateKioskCache();

        revalidatePath('/staff');
        revalidatePath('/staff/calendar');
        revalidatePath('/staff/attendance');
        revalidatePath('/staff/[id]', 'page');

        return {
            success: true,
            message,
            clockedIn: isClockedInNow,
            since: sinceTimeNow
        };
    } catch (e: any) {
        console.error('Error in punchStaffAction:', e);
        return { success: false, error: e.message || 'Failed to record punch' };
    }
}

export async function getStaffProfileBundle(id: string | number, month: number, year: number) {
    try {
        const startDate = `${year}-${String(month + 1).padStart(2, '0')}-01`;
        const lastDay = new Date(year, month + 1, 0).getDate();
        const endDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

        const [staffRes, attRes, advRes, kioskList] = await Promise.all([
            supabase.from('staff').select('*').eq('id', id).maybeSingle(),
            supabase.from('staff_attendance')
                .select('*')
                .eq('staff_id', id)
                .gte('date', startDate)
                .lte('date', endDate)
                .order('date', { ascending: true }),
            supabase.from('staff_advances')
                .select('*')
                .eq('staff_id', id)
                .order('date', { ascending: false }),
            getActiveStaffKioskList().catch(() => [])
        ]);

        let staff = staffRes.data || null;
        let attendance = attRes.data || [];
        let advances = advRes.data || [];

        // Fallbacks to local backup files if empty or paused
        if (!staff) {
            const localStaffList = loadBackupJson<any[]>('staff.json', []);
            staff = localStaffList.find((s: any) => String(s.id) === String(id)) || null;
        }
        if (attendance.length === 0) {
            const localAtt = loadBackupJson<any[]>('staff_attendance.json', []);
            attendance = localAtt.filter((a: any) =>
                String(a.staff_id) === String(id) && a.date >= startDate && a.date <= endDate
            );
        }
        if (advances.length === 0) {
            const localAdv = loadBackupJson<any[]>('staff_advances.json', []);
            advances = localAdv.filter((a: any) => String(a.staff_id) === String(id));
        }

        const kioskItem = kioskList.find((k: any) => String(k.id) === String(id));
        const punchStatus = kioskItem
            ? { clockedIn: kioskItem.clockedIn, since: kioskItem.since }
            : { clockedIn: false, since: null };

        return {
            success: true,
            staff,
            attendance,
            advances,
            punchStatus,
            notFound: !staff
        };
    } catch (e: any) {
        console.error("Error in getStaffProfileBundle:", e);
        return {
            success: false,
            error: e.message,
            staff: null,
            attendance: [],
            advances: [],
            punchStatus: { clockedIn: false, since: null },
            notFound: false
        };
    }
}

export async function deleteAttendanceAction(id: string | number) {
    try {
        // 1. Fetch the attendance record first to get staff_id and date
        let record: any = null;
        try {
            const { data } = await supabase
                .from('staff_attendance')
                .select('*')
                .eq('id', id)
                .maybeSingle();
            if (data) record = data;
        } catch (e) {
            console.warn('[Delete Attendance] Fetch record warning:', e);
        }

        // 2. Delete the attendance record from Supabase
        const { error } = await supabase.from('staff_attendance').delete().eq('id', id);
        if (error) throw error;

        // 3. Delete all raw punch records for that staff member on that date
        if (record?.staff_id && record?.date) {
            try {
                await supabase
                    .from('staff_punches')
                    .delete()
                    .eq('staff_id', record.staff_id)
                    .eq('date', record.date);
            } catch (pErr) {
                console.warn('[Delete Attendance] Punches delete warning:', pErr);
            }

            // Also clean up local backup punches if present
            try {
                const punchesPath = path.join(process.cwd(), 'backups', 'latest', 'staff_punches.json');
                if (fs.existsSync(punchesPath)) {
                    const localPunches = JSON.parse(fs.readFileSync(punchesPath, 'utf-8'));
                    const filteredPunches = localPunches.filter((p: any) =>
                        !(Number(p.staff_id) === Number(record.staff_id) && p.date === record.date)
                    );
                    fs.writeFileSync(punchesPath, JSON.stringify(filteredPunches, null, 2), 'utf-8');
                }
            } catch (backupErr) {
                console.warn('[Delete Attendance] Punches backup delete warning:', backupErr);
            }
        }

        // 4. Clean up local backup attendance
        try {
            const attPath = path.join(process.cwd(), 'backups', 'latest', 'staff_attendance.json');
            if (fs.existsSync(attPath)) {
                const localAtt = JSON.parse(fs.readFileSync(attPath, 'utf-8'));
                const filteredAtt = localAtt.filter((a: any) => String(a.id) !== String(id));
                fs.writeFileSync(attPath, JSON.stringify(filteredAtt, null, 2), 'utf-8');
            }
        } catch (backupErr) {
            console.warn('[Delete Attendance] Attendance backup delete warning:', backupErr);
        }

        revalidatePath('/staff');
        revalidatePath('/staff/calendar');
        revalidatePath('/staff/attendance');
        revalidatePath('/staff/[id]', 'page');
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function updateAttendanceRecordAction(
    id: string | number,
    updates: {
        status: string;
        worked_for: string;
        work_done?: string;
        status_papa?: string;
        punch_in?: string | null;
        punch_out?: string | null;
    }
) {
    try {
        const payload: any = {
            status: updates.status,
            worked_for: updates.worked_for,
            work_done: (updates.work_done || '').replace(/🕒?\s*In:\s*\d{1,2}:\d{2}\s*(?:AM|PM)?(?:\s*\|\s*Out:\s*\d{1,2}:\d{2}\s*(?:AM|PM)?)?/gi, '').trim(),
            status_papa: updates.status_papa || 'Absent',
            punch_in: updates.punch_in || null,
            punch_out: updates.punch_out || null
        };

        const { data, error } = await supabase
            .from('staff_attendance')
            .update(payload)
            .eq('id', id)
            .select()
            .maybeSingle();

        if (error) throw error;

        // Synchronize staff_punches table and hot in-memory cache
        if (data?.staff_id && data?.date) {
            await syncStaffPunchesFromAttendance(
                data.staff_id,
                data.date,
                updates.punch_in !== undefined ? updates.punch_in : data.punch_in,
                updates.punch_out !== undefined ? updates.punch_out : data.punch_out
            );
        }

        // Sync local backup
        try {
            const attPath = path.join(process.cwd(), 'backups', 'latest', 'staff_attendance.json');
            if (fs.existsSync(attPath)) {
                const localAtt = JSON.parse(fs.readFileSync(attPath, 'utf-8'));
                const idx = localAtt.findIndex((a: any) => String(a.id) === String(id));
                if (idx >= 0) {
                    localAtt[idx] = { ...localAtt[idx], ...payload };
                    fs.writeFileSync(attPath, JSON.stringify(localAtt, null, 2), 'utf-8');
                }
            }
        } catch (backupErr) {
            console.warn('[Update Attendance] Backup sync warning:', backupErr);
        }

        invalidateKioskCache();
        revalidatePath('/staff');
        revalidatePath('/staff/calendar');
        revalidatePath('/staff/attendance');
        revalidatePath('/staff/[id]', 'page');

        return { success: true, data };
    } catch (e: any) {
        console.error('Error in updateAttendanceRecordAction:', e);
        return { success: false, error: e.message || 'Failed to update attendance' };
    }
}

"use client";
import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ChevronLeft, ChevronRight, UserX, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { useFinance } from '@/context/FinanceContext';
import { markUnfilledAbsentForMonthAction, submitDailyAttendanceAction } from '@/app/actions/staff';
import { isStaffVisibleInMonthCalendar, isDateAfterTermination } from '@/lib/attendanceUtils';
import AttendanceModal, { AttendanceModalRecord } from '@/components/Staff/AttendanceModal';

function getYesterdayIST(): string {
    const todayIst = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());
    const [y, m, d] = todayIst.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().split('T')[0];
}

export default function AttendanceCalendar({ staffList, attendance, currentMonth }: any) {
    const router = useRouter();
    // @ts-ignore
    const { syncAttendance, refreshData, settings } = useFinance() || {};
    const defaultWorkedFor = settings?.default_attendance_worked_for || 'Me';

    const [attendanceRecords, setAttendanceRecords] = useState<any[]>(attendance || []);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [isMarking, setIsMarking] = useState(false);
    const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [editTarget, setEditTarget] = useState<{ staff: any; date: string; existingRecord?: any } | null>(null);

    useEffect(() => {
        setAttendanceRecords(attendance || []);
    }, [attendance]);

    // currentMonth is "YYYY-MM"
    const [year, monthOneBased] = currentMonth.split('-').map(Number);
    const month = monthOneBased - 1;
    const dateObj = new Date(year, month, 1);
    const monthName = dateObj.toLocaleString('default', { month: 'long' });
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysArray = useMemo(() => Array.from({ length: daysInMonth }, (_, i) => i + 1), [daysInMonth]);

    const visibleStaff = useMemo(
        () => (staffList || []).filter((staff: any) => isStaffVisibleInMonthCalendar(staff, attendanceRecords)),
        [staffList, attendanceRecords]
    );

    const attendanceLookup = useMemo(() => {
        const map = new Map<string, any>();
        for (const rec of attendanceRecords) {
            map.set(`${String(rec.staff_id)}_${rec.date}`, rec);
        }
        return map;
    }, [attendanceRecords]);

    const unfilledSummary = useMemo(() => {
        const yesterdayIST = getYesterdayIST();
        let totalCells = 0;
        const affectedStaffIds = new Set<string>();

        for (const staff of visibleStaff) {
            for (const day of daysArray) {
                const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                if (dateStr > yesterdayIST) continue;
                if (isDateAfterTermination(staff, dateStr)) continue;
                if (!attendanceLookup.has(`${String(staff.id)}_${dateStr}`)) {
                    totalCells++;
                    affectedStaffIds.add(String(staff.id));
                }
            }
        }
        return { totalCells, staffCount: affectedStaffIds.size, yesterdayIST };
    }, [visibleStaff, daysArray, year, month, attendanceLookup]);

    const handleConfirmMarkAbsent = async () => {
        if (isMarking) return;
        setIsMarking(true);
        setFeedback(null);

        try {
            const res = await markUnfilledAbsentForMonthAction(currentMonth);
            if (res.success) {
                const inserted = res.data || [];
                if (inserted.length > 0) {
                    setAttendanceRecords(prev => {
                        const existingKeys = new Set(prev.map(a => `${String(a.staff_id)}_${a.date}`));
                        const additions = inserted.filter((r: any) => !existingKeys.has(`${String(r.staff_id)}_${r.date}`));
                        return [...prev, ...additions];
                    });
                    if (syncAttendance) {
                        syncAttendance(inserted);
                    }
                }
                const insertedCount = res.insertedCount ?? 0;
                const affectedStaffCount = res.affectedStaffCount ?? 0;
                setConfirmOpen(false);
                setFeedback({
                    type: 'success',
                    text: insertedCount > 0
                        ? `Marked ${insertedCount} unfilled date${insertedCount === 1 ? '' : 's'} across ${affectedStaffCount} employee${affectedStaffCount === 1 ? '' : 's'} as Absent.`
                        : 'No unfilled past dates found to mark.'
                });
                if (refreshData) refreshData();
                router.refresh();
                setTimeout(() => setFeedback(null), 5000);
            } else {
                setConfirmOpen(false);
                setFeedback({ type: 'error', text: res.error || 'Failed to mark unfilled dates as absent.' });
            }
        } catch (err: any) {
            setConfirmOpen(false);
            setFeedback({ type: 'error', text: err?.message || 'Unexpected error occurred.' });
        } finally {
            setIsMarking(false);
        }
    };

    const handleEditModalSave = async (updatedRecord: AttendanceModalRecord) => {
        const res = await submitDailyAttendanceAction(updatedRecord.date, [updatedRecord]);
        if (res.success) {
            const savedRecord = res.data?.[0] || updatedRecord;
            setAttendanceRecords(prev => {
                const key = `${String(savedRecord.staff_id)}_${savedRecord.date}`;
                const idx = prev.findIndex(r => `${String(r.staff_id)}_${r.date}` === key);
                if (idx >= 0) {
                    const next = [...prev];
                    next[idx] = { ...next[idx], ...savedRecord };
                    return next;
                }
                return [...prev, savedRecord];
            });
            if (syncAttendance) {
                syncAttendance([savedRecord], updatedRecord.date);
            }
            setEditTarget(null);
            if (refreshData) refreshData();
            router.refresh();
        } else {
            setFeedback({ type: 'error', text: res.error || 'Failed to save attendance.' });
        }
    };

    const handlePrevMonth = () => {
        const prev = new Date(year, month - 1, 1);
        const prevStr = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
        router.push(`/staff/calendar?month=${prevStr}`);
    };

    const handleNextMonth = () => {
        const next = new Date(year, month + 1, 1);
        const nextStr = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
        router.push(`/staff/calendar?month=${nextStr}`);
    };

    const getAttendanceRecord = (staffId: any, day: number) => {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const record = attendanceLookup.get(`${String(staffId)}_${dateStr}`);
        if (record) return record;

        // If no attendance record, check if staff is currently Terminated
        const staff = (staffList || []).find((s: any) => String(s.id) === String(staffId));
        if (staff && staff.status?.startsWith('Terminated')) {
            const termDateStr = staff.status.split(':')[1];
            if (!termDateStr || dateStr >= termDateStr) {
                return { status: 'Terminated', isTerminated: true };
            }
        }
        return null;
    };

    const normalizeStatus = (status: string) => {
        if (!status) return null;
        // Normalize "Half-Day" (DB) vs "Half Day" (Old UI)
        if (status === 'Half-Day' || status === 'Half Day') return 'Half-Day';
        return status;
    };

    const getCellDetails = (record: any) => {
        if (!record) return null;
        if (record.isTerminated) {
            return {
                bgColor: 'bg-gray-600/40 text-gray-400 border border-white/10 shadow-[0_0_10px_rgba(100,100,100,0.1)]',
                text: 'T',
                tooltip: 'Terminated',
                textClass: 'text-xs'
            };
        }

        const workedFor = record.worked_for || 'Me';
        const status = normalizeStatus(record.status);
        const statusPapa = normalizeStatus(record.status_papa);
        const workDone = record.work_done;

        let bgColor = '';
        let text = '';
        let tooltip = '';
        let textClass = 'text-xs';

        const is2xOvertime = (st?: string | null, wd?: string | null) => {
            if (st && st.includes('2')) return true;
            if (wd && /\[2x\s*OT\]|\[OT:2\]|\[2x\]|\(2x\s*OT\)/i.test(wd)) return true;
            return false;
        };

        const cleanWork = (workDone || '').replace(/\[2x\s*OT\]\s*/gi, '').replace(/\[1\.5x\s*OT\]\s*/gi, '').trim();

        if (workedFor === 'Me') {
            const is2x = is2xOvertime(status, workDone);
            const otLabel = is2x ? 'Overtime (2)' : 'Overtime (1.5)';
            tooltip = `Worked for Me: ${status?.startsWith('Overtime') ? otLabel : status}`;
            if (status === 'Present') {
                bgColor = 'bg-green-500 text-black shadow-[0_0_10px_rgba(34,197,94,0.4)]';
                text = 'P';
            } else if (status === 'Half-Day') {
                bgColor = 'bg-yellow-500 text-black shadow-[0_0_10px_rgba(234,179,8,0.4)]';
                text = 'H';
            } else if (status === 'Overtime' || status?.startsWith('Overtime')) {
                bgColor = 'bg-purple-500 text-black shadow-[0_0_10px_rgba(168,85,247,0.4)]';
                text = is2x ? '2OT' : 'OT';
            } else {
                bgColor = 'bg-red-500 text-black shadow-[0_0_10px_rgba(239,68,68,0.4)]';
                text = 'A';
            }
        } else if (workedFor === 'Papa') {
            const actualStatusPapa = statusPapa || 'Present';
            const is2x = is2xOvertime(actualStatusPapa, workDone);
            const otLabel = is2x ? 'Overtime (2)' : 'Overtime (1.5)';
            tooltip = `Worked for Papa: ${actualStatusPapa?.startsWith('Overtime') ? otLabel : actualStatusPapa}`;
            if (actualStatusPapa === 'Present') {
                bgColor = 'bg-blue-500 text-black shadow-[0_0_10px_rgba(59,130,246,0.4)]';
                text = 'P';
            } else if (actualStatusPapa === 'Half-Day') {
                bgColor = 'bg-cyan-500 text-black shadow-[0_0_10px_rgba(6,182,212,0.4)]';
                text = 'H';
            } else if (actualStatusPapa === 'Overtime' || actualStatusPapa?.startsWith('Overtime')) {
                bgColor = 'bg-indigo-500 text-black shadow-[0_0_10px_rgba(99,102,241,0.4)]';
                text = is2x ? '2OT' : 'OT';
            } else {
                bgColor = 'bg-red-500 text-black shadow-[0_0_10px_rgba(239,68,68,0.4)]';
                text = 'A';
            }
        } else if (workedFor === 'Both') {
            const displayStatusMe = status || 'Present';
            const displayStatusPapa = statusPapa || 'Present';
            const is2xMe = is2xOvertime(displayStatusMe, workDone);
            const is2xPapa = is2xOvertime(displayStatusPapa, workDone);
            const otLabelMe = is2xMe ? 'Overtime (2)' : 'Overtime (1.5)';
            const otLabelPapa = is2xPapa ? 'Overtime (2)' : 'Overtime (1.5)';

            tooltip = `Worked for Both: Me (${displayStatusMe?.startsWith('Overtime') ? otLabelMe : displayStatusMe}) | Papa (${displayStatusPapa?.startsWith('Overtime') ? otLabelPapa : displayStatusPapa})`;
            
            let fromColor = 'from-green-500';
            let toColor = 'to-blue-500';
            let meChar = 'P';
            let papaChar = 'P';

            if (displayStatusMe === 'Half-Day') {
                fromColor = 'from-yellow-500';
                meChar = 'H';
            } else if (displayStatusMe === 'Absent') {
                fromColor = 'from-red-500';
                meChar = 'A';
            } else if (displayStatusMe === 'Overtime' || displayStatusMe?.startsWith('Overtime')) {
                fromColor = 'from-purple-500';
                meChar = is2xMe ? '2OT' : 'OT';
            }

            if (displayStatusPapa === 'Half-Day') {
                toColor = 'to-cyan-500';
                papaChar = 'H';
            } else if (displayStatusPapa === 'Absent') {
                toColor = 'to-red-500';
                papaChar = 'A';
            } else if (displayStatusPapa === 'Overtime' || displayStatusPapa?.startsWith('Overtime')) {
                toColor = 'to-indigo-500';
                papaChar = is2xPapa ? '2OT' : 'OT';
            }

            bgColor = `bg-gradient-to-br ${fromColor} ${toColor} text-black font-semibold`;
            text = `${meChar}/${papaChar}`;
            textClass = 'text-[9px] leading-none';
        }

        if (cleanWork) {
            tooltip += ` (Work: ${cleanWork})`;
        }

        let punchText = '';
        const formatTime = (ts?: string) => {
            if (!ts) return '';
            try {
                return new Intl.DateTimeFormat('en-US', {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: true
                }).format(new Date(ts));
            } catch {
                return '';
            }
        };
        const inT = formatTime(record.punch_in) || (record.work_done?.match(/In:\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i)?.[1]) || '';
        const outT = formatTime(record.punch_out) || (record.work_done?.match(/Out:\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i)?.[1]) || '';
        if (inT || outT) {
            punchText = `🕒 In: ${inT || '--'} | Out: ${outT || 'Working'}`;
        }

        return { bgColor, text, tooltip, textClass, punchText };
    };

    return (
        <div className="flex flex-col gap-4 sm:gap-6 p-2 sm:p-6 md:p-8 text-white w-full mb-24 animate-in fade-in duration-500 overflow-hidden">
            {/* Header */}
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between w-full gap-3">
                <div className="flex items-center gap-3">
                    <Link href="/staff" className="p-2 bg-white/5 rounded-lg hover:bg-white/10 transition-colors shrink-0">
                        <ArrowLeft size={18} />
                    </Link>
                    <h1 className="text-xl sm:text-2xl font-bold">Attendance Calendar</h1>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
                    <button
                        type="button"
                        onClick={() => setConfirmOpen(true)}
                        disabled={isMarking || unfilledSummary.totalCells === 0}
                        className="flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold border transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed bg-red-500/15 hover:bg-red-500/25 text-red-300 border-red-500/30 hover:border-red-400/50"
                        title={unfilledSummary.totalCells === 0 ? 'All eligible dates up to yesterday are already marked' : `Mark ${unfilledSummary.totalCells} unfilled date(s) as Absent`}
                    >
                        <UserX size={16} className="shrink-0" />
                        <span>Mark Unfilled as Absent</span>
                        {unfilledSummary.totalCells > 0 && (
                            <span className="px-1.5 py-0.5 text-[11px] rounded-md bg-red-500/25 text-red-200 font-bold">
                                {unfilledSummary.totalCells}
                            </span>
                        )}
                    </button>

                    <div className="flex items-center justify-between sm:justify-end gap-2 bg-white/5 p-1 rounded-xl">
                        <button onClick={handlePrevMonth} className="p-2 hover:bg-white/10 rounded-lg transition-colors">
                            <ChevronLeft size={18} />
                        </button>
                        <span className="text-sm sm:text-xl font-bold min-w-[130px] sm:min-w-[160px] text-center">{monthName} {year}</span>
                        <button onClick={handleNextMonth} className="p-2 hover:bg-white/10 rounded-lg transition-colors">
                            <ChevronRight size={18} />
                        </button>
                    </div>
                </div>
            </div>

            {feedback && (
                <div className={`flex items-center gap-2.5 px-4 py-3 rounded-xl text-xs sm:text-sm font-medium border animate-in fade-in duration-200 ${
                    feedback.type === 'success'
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-red-500/15 text-red-300 border-red-500/30'
                }`}>
                    {feedback.type === 'success' ? <CheckCircle2 size={17} className="shrink-0" /> : <XCircle size={17} className="shrink-0" />}
                    <span>{feedback.text}</span>
                </div>
            )}

            {/* Calendar Grid */}
            <div className="glass rounded-2xl border border-white/5 overflow-hidden p-2 sm:p-6">
                <div className="overflow-x-auto pb-2 custom-scrollbar">
                    <table className="w-full border-collapse min-w-[max-content]">
                        <thead>
                            <tr>
                                <th className="p-2.5 sm:p-4 text-left border-b border-white/10 bg-[#0a0a0a] sticky left-0 z-20 min-w-[130px] sm:min-w-[200px] border-r border-white/10 shadow-[4px_0_10px_rgba(0,0,0,0.5)] text-xs sm:text-sm">
                                    Staff Name
                                </th>
                                {daysArray.map(day => (
                                    <th key={day} className="p-2 text-center border-b border-white/10 min-w-[40px] text-xs text-gray-400 font-medium">
                                        {day}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {visibleStaff.map((staff: any, rowIdx: number) => (
                                <tr key={staff.id} className="hover:bg-white/5 transition-colors border-b border-white/5 last:border-0 group">
                                    <td className="p-2.5 sm:p-4 border-r border-white/10 sticky left-0 z-10 bg-[#0a0a0a] group-hover:bg-[#111] transition-colors shadow-[4px_0_10px_rgba(0,0,0,0.5)]">
                                        <div className="font-bold whitespace-nowrap text-gray-200 text-xs sm:text-sm">{staff.name}</div>
                                        <div className="text-[11px] text-gray-500">{staff.role}</div>
                                    </td>
                                    {daysArray.map(day => {
                                        const record = getAttendanceRecord(staff.id, day);
                                        const cell = getCellDetails(record);
                                        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                                        const isTerminatedCell = Boolean(record?.isTerminated);
                                        const tooltipPosition = rowIdx === 0 ? 'top-full mt-2' : 'bottom-full mb-2';
                                        return (
                                            <td key={day} className="p-1 text-center min-w-[40px]">
                                                {cell ? (
                                                    isTerminatedCell ? (
                                                        <div
                                                            className={`w-8 h-8 mx-auto rounded-lg flex items-center justify-center font-bold group/cell relative hover:z-30 ${cell.textClass} ${cell.bgColor}`}
                                                        >
                                                            {cell.text}
                                                            <div className={`absolute ${tooltipPosition} left-1/2 -translate-x-1/2 hidden group-hover/cell:block z-30 bg-[#0e0e0e] border border-white/10 text-xs px-3 py-2 rounded-lg whitespace-normal w-max max-w-[220px] break-words shadow-xl pointer-events-none text-left`}>
                                                                <div className="font-semibold text-gray-300 mb-0.5">{dateStr}</div>
                                                                <div className="text-gray-400">{cell.tooltip}</div>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => setEditTarget({ staff, date: dateStr, existingRecord: record })}
                                                            className={`w-8 h-8 mx-auto rounded-lg flex items-center justify-center font-bold transition-all hover:scale-110 cursor-pointer group/cell relative hover:z-30 ${cell.textClass} ${cell.bgColor}`}
                                                        >
                                                            {cell.text}
                                                            <div className={`absolute ${tooltipPosition} left-1/2 -translate-x-1/2 hidden group-hover/cell:block z-30 bg-[#0e0e0e] border border-white/10 text-xs px-3 py-2 rounded-lg whitespace-normal w-max max-w-[220px] break-words shadow-xl pointer-events-none text-left`}>
                                                                <div className="font-semibold text-gray-300 mb-0.5">{dateStr}</div>
                                                                <div className="text-gray-400">{cell.tooltip}</div>
                                                                {cell.punchText && (
                                                                    <div className="text-emerald-400 mt-1 font-mono text-[11px] font-medium border-t border-white/10 pt-1">
                                                                        {cell.punchText}
                                                                    </div>
                                                                )}
                                                                <div className="text-[10px] text-gray-500 mt-1 italic">Click to edit</div>
                                                            </div>
                                                        </button>
                                                    )
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditTarget({ staff, date: dateStr })}
                                                        className="w-8 h-8 mx-auto rounded-lg flex items-center justify-center text-transparent hover:text-gray-400 hover:bg-white/10 transition-colors cursor-pointer text-xs font-bold"
                                                        title={`Mark attendance for ${staff.name} on ${dateStr}`}
                                                    >
                                                        +
                                                    </button>
                                                )}
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
            {/* Legend */}
            <div className="flex flex-wrap gap-6 mt-4 justify-center">
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-green-500/50"></div>
                    <span className="text-sm text-gray-400">Present (Mine)</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-yellow-500/50"></div>
                    <span className="text-sm text-gray-400">Half Day (Mine)</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-purple-500/50"></div>
                    <span className="text-sm text-gray-400">Overtime (Mine)</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-red-500/50"></div>
                    <span className="text-sm text-gray-400">Absent (Mine)</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-blue-500/50"></div>
                    <span className="text-sm text-gray-400">Worked for Papa</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-gradient-to-br from-green-500/50 to-blue-500/50"></div>
                    <span className="text-sm text-gray-400">Worked for Both</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-gray-500/50"></div>
                    <span className="text-sm text-gray-400">Terminated</span>
                </div>
            </div>

            {/* Confirmation Modal */}
            {confirmOpen && (
                <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-[#0e0e0e] border border-white/10 p-5 sm:p-6 rounded-2xl w-full max-w-md shadow-2xl flex flex-col gap-4 animate-in zoom-in-95 duration-150">
                        <div className="flex items-start gap-3">
                            <div className="p-2.5 rounded-xl bg-red-500/15 text-red-400 border border-red-500/20 shrink-0">
                                <AlertTriangle size={22} />
                            </div>
                            <div>
                                <h2 className="text-lg font-bold text-white">Mark Unfilled Dates as Absent?</h2>
                                <p className="text-xs sm:text-sm text-gray-400 mt-1">
                                    This will mark <span className="text-white font-semibold">{unfilledSummary.totalCells}</span> unfilled empty date{unfilledSummary.totalCells === 1 ? '' : 's'} across <span className="text-white font-semibold">{unfilledSummary.staffCount}</span> visible employee{unfilledSummary.staffCount === 1 ? '' : 's'} in <span className="text-[var(--accent)] font-semibold">{monthName} {year}</span> as <span className="text-red-400 font-semibold">Absent</span>.
                                </p>
                            </div>
                        </div>

                        <div className="bg-white/5 border border-white/10 rounded-xl p-3 text-xs text-gray-300 space-y-1">
                            <div>• Only empty dates up to yesterday (<span className="font-mono text-gray-200">{unfilledSummary.yesterdayIST}</span>) are affected.</div>
                            <div>• Existing Present, Half-Day, Overtime, or Absent entries will not be overwritten.</div>
                        </div>

                        <div className="flex gap-3 mt-1">
                            <button
                                type="button"
                                onClick={() => setConfirmOpen(false)}
                                disabled={isMarking}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 text-gray-300 text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmMarkAbsent}
                                disabled={isMarking}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-red-500 hover:bg-red-600 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shadow-lg shadow-red-500/20"
                            >
                                {isMarking ? 'Marking...' : 'Confirm & Mark Absent'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Inline Edit / Mark Attendance Modal */}
            {editTarget && (
                <AttendanceModal
                    staff={editTarget.staff}
                    date={editTarget.date}
                    existingRecord={editTarget.existingRecord}
                    defaultWorkedFor={defaultWorkedFor}
                    showDate
                    onClose={() => setEditTarget(null)}
                    onSave={handleEditModalSave}
                />
            )}
        </div>
    );
}

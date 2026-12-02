"use client";
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useFinance } from '@/context/FinanceContext';
import { ArrowLeft, Save, CheckCircle, XCircle, Clock, Zap, Pencil, ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { submitDailyAttendanceAction, clearDailyAttendanceAction } from '@/app/actions/staff';
import { formatPunchTime } from '@/lib/attendanceUtils';
import AttendanceModal, { AttendanceModalRecord } from '@/components/Staff/AttendanceModal';

interface AttendanceRecord {
    status: string;
    worked_for: string;
    work_done: string;
    status_papa: string;
    punch_in?: string;
    punch_out?: string;
}

export default function AttendancePage() {
    // @ts-ignore
    const { staffList, attendance: allAttendance, refreshData, settings, syncAttendance, clearAttendanceForDate } = useFinance();
    const [date, setDate] = useState(() => {
        const d = new Date();
        d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
        return d.toISOString().split('T')[0];
    });

    // Support ?date=YYYY-MM-DD from calendar or URL
    useEffect(() => {
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const qDate = params.get('date');
            if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate)) {
                setDate(qDate);
            }
        }
    }, []);

    const handlePrevDay = () => {
        const d = new Date(date);
        d.setDate(d.getDate() - 1);
        setDate(d.toISOString().split('T')[0]);
    };

    const handleNextDay = () => {
        const d = new Date(date);
        d.setDate(d.getDate() + 1);
        setDate(d.toISOString().split('T')[0]);
    };

    const [loading, setLoading] = useState(false);
    const [attendance, setAttendance] = useState<Record<string, AttendanceRecord>>({});
    const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);

    const defaultWorkedFor = settings?.default_attendance_worked_for || 'Me';

    // Modal state
    const [modalTarget, setModalTarget] = useState<{ staff: any; initialStatus?: string } | null>(null);

    // Load existing attendance for selected date
    useEffect(() => {
        if (allAttendance && staffList) {
            const dailyStatus: Record<string, AttendanceRecord> = {};
            allAttendance.forEach((a: any) => {
                if (a.date && a.date.startsWith(date)) {
                    dailyStatus[a.staff_id] = {
                        status: a.status || 'Absent',
                        worked_for: a.worked_for || defaultWorkedFor,
                        work_done: a.work_done || '',
                        status_papa: a.status_papa || 'Absent',
                        punch_in: a.punch_in,
                        punch_out: a.punch_out
                    };
                }
            });
            setAttendance(dailyStatus);
        }
    }, [date, allAttendance, staffList, defaultWorkedFor]);

    const handleQuickStatus = (staff: any, clickedStatus: string) => {
        const existing = attendance[staff.id];
        const workedFor = existing?.worked_for || defaultWorkedFor;
        const newRecord: AttendanceRecord = {
            status: (workedFor === 'Papa' || clickedStatus === 'Absent') ? 'Absent' : clickedStatus,
            worked_for: workedFor,
            work_done: existing?.work_done || '',
            status_papa: (workedFor === 'Me' || clickedStatus === 'Absent') ? 'Absent' : clickedStatus,
            punch_in: existing?.punch_in,
            punch_out: existing?.punch_out
        };
        setAttendance(prev => ({
            ...prev,
            [staff.id]: newRecord
        }));
        if (syncAttendance) {
            syncAttendance([{ staff_id: staff.id, date, ...newRecord }], date);
        }
    };

    const handleOpenModal = (staff: any, clickedStatus?: string) => {
        setModalTarget({ staff, initialStatus: clickedStatus });
    };

    const handleModalSave = (updatedRecord: AttendanceModalRecord) => {
        setAttendance(prev => ({
            ...prev,
            [updatedRecord.staff_id]: updatedRecord
        }));
        setModalTarget(null);

        // Optimistically sync FinanceContext immediately so router revalidation never flashes old data
        if (syncAttendance) {
            syncAttendance([updatedRecord], date);
        }

        // Instantly persist the confirmed attendance record to Supabase and sync punches
        submitDailyAttendanceAction(date, [updatedRecord]).then((res) => {
            if (res.success && syncAttendance && res.data) {
                syncAttendance(res.data, date);
            } else if (!res.success) {
                setSaveMessage({ type: 'error', text: `Failed to save attendance: ${res.error || 'Unknown error'}` });
            }
        }).catch(err => {
            console.warn('[Attendance Modal] Auto-save error:', err);
            setSaveMessage({ type: 'error', text: 'Failed to save attendance. Please try again.' });
        });
    };

    const handleSave = async () => {
        setLoading(true);
        setSaveMessage(null);
        const records = Object.keys(attendance).map(staffId => ({
            staff_id: staffId,
            date: date,
            status: attendance[staffId].status,
            worked_for: attendance[staffId].worked_for,
            work_done: attendance[staffId].work_done,
            status_papa: attendance[staffId].status_papa,
            punch_in: attendance[staffId].punch_in,
            punch_out: attendance[staffId].punch_out
        }));

        // Include absent records for staff who are currently 'On Leave'
        const onLeaveStaff = (staffList || []).filter((s: any) => s.status?.startsWith('On Leave'));
        onLeaveStaff.forEach((s: any) => {
            if (!records.some(r => String(r.staff_id) === String(s.id))) {
                records.push({
                    staff_id: String(s.id),
                    date: date,
                    status: 'Absent',
                    worked_for: settings?.default_attendance_worked_for || 'Me',
                    work_done: 'On Leave',
                    status_papa: 'Absent',
                    punch_in: undefined,
                    punch_out: undefined
                });
            }
        });

        // Optimistically sync FinanceContext immediately so router revalidation never flashes old data
        if (syncAttendance) {
            syncAttendance(records, date);
        }

        const { success, data, error } = await submitDailyAttendanceAction(date, records);
        if (success) {
            if (syncAttendance) {
                syncAttendance(data || records.map(r => ({ ...r, date })), date);
            }
            setSaveMessage({ type: 'success', text: 'Attendance saved successfully!' });
            setTimeout(() => setSaveMessage(null), 4000);
        } else {
            setSaveMessage({ type: 'error', text: `Failed to save attendance: ${error}` });
        }
        setLoading(false);
    };

    const handleClearAll = async () => {
        setLoading(true);
        setSaveMessage(null);

        // Instantly reset local UI state
        setAttendance({});

        // Clear database records for this date
        const { success, error } = await clearDailyAttendanceAction(date);
        if (success) {
            if (clearAttendanceForDate) {
                clearAttendanceForDate(date);
            }
            setSaveMessage({ type: 'success', text: 'All attendance cleared for selected date!' });
            setTimeout(() => setSaveMessage(null), 4000);
        } else {
            setSaveMessage({ type: 'error', text: `Failed to clear attendance: ${error}` });
        }
        setLoading(false);
    };

    const getAttendanceSummary = (rec: AttendanceRecord) => {
        if (!rec) return null;
        const is2x = /\[2x\s*OT\]|\[OT:2\]|\[2x\]|\(2x\s*OT\)/i.test(rec.work_done || '') || rec.status?.includes('2') || rec.status_papa?.includes('2');
        const otLabel = is2x ? 'Overtime (2)' : 'Overtime (1.5)';

        const formatStatus = (st: string) => {
            if (!st) return 'Absent';
            if (st === 'Overtime' || st.startsWith('Overtime')) return otLabel;
            return st;
        };

        const parts = [];
        if (rec.worked_for === 'Me') {
            parts.push(`Worked for Me (${formatStatus(rec.status)})`);
        } else if (rec.worked_for === 'Papa') {
            parts.push(`Worked for Papa (${formatStatus(rec.status_papa)})`);
        } else if (rec.worked_for === 'Both') {
            parts.push(`Worked for Both (Me: ${formatStatus(rec.status)}, Papa: ${formatStatus(rec.status_papa)})`);
        }
        const cleanWork = (rec.work_done || '').replace(/\[2x\s*OT\]\s*/gi, '').replace(/\[1\.5x\s*OT\]\s*/gi, '').trim();
        const isPunchString = /^🕒?\s*In:/i.test(cleanWork);
        if (cleanWork && !isPunchString) {
            parts.push(`Work: "${cleanWork}"`);
        }
        return parts.join(' | ');
    };

    return (
        <div className="flex flex-col gap-4 sm:gap-6 p-2 sm:p-6 md:p-8 text-white max-w-[800px] mx-auto mb-28 w-full">
            {/* Header */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <Link href="/staff" className="p-2 bg-white/5 rounded-lg hover:bg-white/10 transition-colors shrink-0">
                        <ArrowLeft size={18} />
                    </Link>
                    <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Mark Attendance</h1>
                </div>
                <div className="flex items-center justify-between sm:justify-end gap-1 bg-black/40 border border-white/10 rounded-xl p-1 shrink-0">
                    <button
                        type="button"
                        onClick={handlePrevDay}
                        className="p-1.5 hover:bg-white/5 rounded-lg transition-colors text-gray-400 hover:text-white"
                        title="Previous Day"
                    >
                        <ChevronLeft size={16} />
                    </button>
                    <input
                        type="date"
                        className="bg-transparent border-0 text-xs sm:text-sm focus:outline-none [color-scheme:dark] px-2 py-1 cursor-pointer font-medium"
                        value={date}
                        onChange={e => setDate(e.target.value)}
                    />
                    <button
                        type="button"
                        onClick={handleNextDay}
                        className="p-1.5 hover:bg-white/5 rounded-lg transition-colors text-gray-400 hover:text-white"
                        title="Next Day"
                    >
                        <ChevronRight size={16} />
                    </button>
                </div>
            </div>

            {/* List */}
            <div className="glass overflow-hidden rounded-xl border border-white/10">
                {!staffList ? (
                    <div className="p-10 text-center text-gray-500">Loading...</div>
                ) : (
                    <div>
                        <div className="grid grid-cols-[1fr_repeat(4,38px)] sm:grid-cols-[1fr_repeat(4,52px)] md:grid-cols-[1fr_repeat(4,60px)] gap-1 sm:gap-2 p-2.5 sm:p-4 border-b border-white/10 bg-white/5 text-[11px] sm:text-xs text-gray-400 font-bold uppercase tracking-wider text-center items-center">
                            <div className="text-left truncate">Staff Member</div>
                            <div title="Present"><span className="hidden sm:inline">Pres</span><span className="sm:hidden">P</span></div>
                            <div title="Half-Day"><span className="hidden sm:inline">Half</span><span className="sm:hidden">H</span></div>
                            <div title="Absent"><span className="hidden sm:inline">Abs</span><span className="sm:hidden">A</span></div>
                            <div title="Overtime"><span className="hidden sm:inline">Over</span><span className="sm:hidden">OT</span></div>
                        </div>

                        {staffList.filter((s: any) => !s.status?.startsWith('Terminated') && !s.status?.startsWith('On Leave')).map((staff: any) => {
                            const rec = attendance[staff.id];
                            // Determine which status to display on the quick-buttons (prefer Me's, fallback to Papa's status if worked only for Papa)
                            const displayStatus = rec ? (rec.worked_for === 'Papa' ? rec.status_papa : rec.status) : undefined;
                            // Determine display styling (dimmed/grayed out if it's Papa's, to indicate it's not Me's project)
                            const isPapaOnly = rec?.worked_for === 'Papa';

                            return (
                                <div key={staff.id} className="grid grid-cols-[1fr_repeat(4,38px)] sm:grid-cols-[1fr_repeat(4,52px)] md:grid-cols-[1fr_repeat(4,60px)] gap-1 sm:gap-2 p-2 sm:p-4 border-b border-white/5 items-center hover:bg-white/5 transition-colors">
                                    <div onClick={() => handleOpenModal(staff)} className="cursor-pointer group min-w-0 pr-1">
                                        <div className="font-bold text-sm sm:text-base flex items-center gap-1.5 group-hover:text-[var(--accent)] transition-colors truncate">
                                            <span className="truncate">{staff.name}</span>
                                            <Pencil size={11} className="opacity-0 group-hover:opacity-100 transition-opacity text-gray-400 shrink-0" />
                                        </div>
                                        <div className="text-[11px] sm:text-xs text-gray-500 truncate">{staff.role}</div>
                                        {(() => {
                                            const inDisplay = formatPunchTime(rec?.punch_in) || (rec?.work_done?.match(/In:\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i)?.[1]);
                                            const outDisplay = formatPunchTime(rec?.punch_out) || (rec?.work_done?.match(/Out:\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i)?.[1]);
                                            if (!inDisplay && !outDisplay) return null;
                                            return (
                                                <div className="flex items-center gap-1 mt-1 text-[10px] sm:text-[11px] font-mono font-medium text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded-md w-fit max-w-full truncate">
                                                    <Clock size={10} className="text-emerald-400 shrink-0" />
                                                    <span className="truncate">In: {inDisplay || '--'} • Out: {outDisplay || 'Working'}</span>
                                                </div>
                                            );
                                        })()}
                                        {rec && (
                                            <div className="text-[11px] sm:text-xs text-[var(--accent)] mt-0.5 font-medium truncate max-w-full" title={getAttendanceSummary(rec) || ""}>
                                                {getAttendanceSummary(rec)}
                                            </div>
                                        )}
                                    </div>

                                    {/* Present */}
                                    <button
                                        onClick={() => handleOpenModal(staff, 'Present')}
                                        className={`w-full h-9 sm:h-10 p-1 sm:p-2 rounded-lg flex items-center justify-center transition-all ${
                                            displayStatus === 'Present' 
                                                ? `bg-emerald-500 text-black scale-105 sm:scale-110 shadow-lg shadow-emerald-500/20 font-bold ${isPapaOnly ? 'ring-2 ring-blue-400 ring-offset-1 ring-offset-black' : ''}`
                                                : 'bg-white/5 text-gray-600 hover:bg-white/10'
                                        }`}
                                        title="Present"
                                    >
                                        <CheckCircle className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                                    </button>

                                    {/* Half Day */}
                                    <button
                                        onClick={() => handleOpenModal(staff, 'Half-Day')}
                                        className={`w-full h-9 sm:h-10 p-1 sm:p-2 rounded-lg flex items-center justify-center transition-all ${
                                            displayStatus === 'Half-Day'
                                                ? `bg-amber-500 text-black scale-105 sm:scale-110 shadow-lg shadow-amber-500/20 font-bold ${isPapaOnly ? 'ring-2 ring-blue-400 ring-offset-1 ring-offset-black' : ''}`
                                                : 'bg-white/5 text-gray-600 hover:bg-white/10'
                                        }`}
                                        title="Half-Day"
                                    >
                                        <Clock className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                                    </button>

                                    {/* Absent */}
                                    <button
                                        onClick={() => handleQuickStatus(staff, 'Absent')}
                                        className={`w-full h-9 sm:h-10 p-1 sm:p-2 rounded-lg flex items-center justify-center transition-all ${
                                            displayStatus === 'Absent'
                                                ? `bg-red-500 text-white scale-105 sm:scale-110 shadow-lg shadow-red-500/20 font-bold ${isPapaOnly ? 'ring-2 ring-blue-400 ring-offset-1 ring-offset-black' : ''}`
                                                : 'bg-white/5 text-gray-600 hover:bg-white/10'
                                        }`}
                                        title="Absent"
                                    >
                                        <XCircle className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                                    </button>

                                    {/* Overtime */}
                                    <button
                                        onClick={() => handleOpenModal(staff, 'Overtime')}
                                        className={`w-full h-9 sm:h-10 p-1 sm:p-2 rounded-lg flex items-center justify-center transition-all ${
                                            displayStatus?.startsWith('Overtime')
                                                ? `bg-purple-500 text-black scale-105 sm:scale-110 shadow-lg shadow-purple-500/20 font-bold ${isPapaOnly ? 'ring-2 ring-blue-400 ring-offset-1 ring-offset-black' : ''}`
                                                : 'bg-white/5 text-gray-600 hover:bg-white/10'
                                        }`}
                                        title="Overtime"
                                    >
                                        <Zap className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between sticky bottom-[82px] md:bottom-6 bg-black/85 backdrop-blur-xl p-3 sm:p-4 rounded-2xl border border-white/15 gap-2.5 shadow-2xl z-40">
                <div className="flex items-center justify-between sm:justify-start gap-2">
                    <button
                        type="button"
                        onClick={handleClearAll}
                        disabled={loading}
                        className="bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 hover:border-red-500/40 px-3.5 py-2.5 sm:px-4 sm:py-3 rounded-xl font-semibold transition-all flex items-center justify-center gap-2 text-xs sm:text-sm disabled:opacity-50 cursor-pointer flex-1 sm:flex-initial"
                        title="Clear all attendance for this date"
                    >
                        <Trash2 size={16} /> Clear Attendance
                    </button>
                    {saveMessage && (
                        <div className={`px-3 py-1.5 sm:px-4 sm:py-2 rounded-lg text-xs sm:text-sm font-semibold animate-in fade-in duration-300 ${
                            saveMessage.type === 'success' ? 'bg-green-500/20 text-green-400 border border-green-500/30' : 'bg-red-500/20 text-red-400 border border-red-500/30'
                        }`}>
                            {saveMessage.text}
                        </div>
                    )}
                </div>
                <button
                    onClick={handleSave}
                    disabled={loading}
                    className="bg-[var(--accent)] text-black px-6 sm:px-8 py-3 rounded-xl font-bold hover:opacity-90 transition-opacity flex items-center justify-center gap-2 shadow-xl shadow-[var(--accent)]/10 cursor-pointer text-sm sm:text-base w-full sm:w-auto"
                >
                    {loading ? 'Saving...' : <><Save size={18} /> Save Attendance</>}
                </button>
            </div>

            {/* Attendance Details Modal */}
            {modalTarget && (
                <AttendanceModal
                    staff={modalTarget.staff}
                    date={date}
                    existingRecord={attendance[modalTarget.staff.id]}
                    initialStatus={modalTarget.initialStatus}
                    defaultWorkedFor={defaultWorkedFor}
                    onClose={() => setModalTarget(null)}
                    onSave={handleModalSave}
                />
            )}
        </div>
    );
}


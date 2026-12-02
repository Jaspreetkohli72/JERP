"use client";
import React, { useState, useEffect, useRef } from 'react';
import { Clock, Zap } from 'lucide-react';
import { formatPunchTime } from '@/lib/attendanceUtils';

export interface AttendanceModalRecord {
    staff_id: string;
    date: string;
    status: string;
    worked_for: string;
    work_done: string;
    status_papa: string;
    punch_in?: string;
    punch_out?: string;
}

interface AttendanceModalProps {
    staff: any;
    date: string;
    existingRecord?: Partial<AttendanceModalRecord> | null;
    initialStatus?: string;
    defaultWorkedFor?: string;
    showDate?: boolean;
    onClose: () => void;
    onSave: (record: AttendanceModalRecord) => void | Promise<void>;
}

const getIstTimeInput = (ts?: string) => {
    if (!ts) return '';
    try {
        const d = new Date(ts);
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).formatToParts(d);
        const hour = parts.find(p => p.type === 'hour')?.value || '00';
        const minute = parts.find(p => p.type === 'minute')?.value || '00';
        return `${hour}:${minute}`;
    } catch {
        return '';
    }
};

const parseTimeToIso = (timeStr: string, dateStr: string): string | null => {
    if (!timeStr || !timeStr.trim()) return null;
    const trimmed = timeStr.trim();
    if (trimmed.includes('T')) return trimmed;

    const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!match) return null;

    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const ampm = match[4]?.toUpperCase();

    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;

    const pad = (n: number) => String(n).padStart(2, '0');
    return `${dateStr}T${pad(hours)}:${pad(minutes)}:00+05:30`;
};

const roundHoursForAttendance = (hours: number): number => {
    const floor = Math.floor(hours);
    const decimal = Math.round((hours - floor) * 10) / 10;
    return decimal > 0.5 ? floor + 1 : floor;
};

const calculateAttendanceFromTimes = (inTime: string, outTime: string, currentStatus?: string): string => {
    if (!inTime) return currentStatus || 'Absent';
    if (!outTime) {
        if (currentStatus === 'Overtime') return 'Overtime';
        return 'Present';
    }
    const [inH, inM] = inTime.split(':').map(Number);
    const [outH, outM] = outTime.split(':').map(Number);
    let diffMinutes = (outH * 60 + outM) - (inH * 60 + inM);
    if (diffMinutes < 0) diffMinutes += 24 * 60;
    const hours = diffMinutes / 60;
    const rounded = roundHoursForAttendance(hours);

    if (rounded < 3) return 'Absent';
    if (rounded < 7) return 'Half-Day';
    if (rounded <= 10) return 'Present';
    return 'Overtime';
};

function buildInitialModalState(
    existing: Partial<AttendanceModalRecord> | null | undefined,
    date: string,
    defaultWorkedFor: string,
    initialStatus?: string
) {
    const workedForVal = existing?.worked_for || defaultWorkedFor;
    const rawStatus = initialStatus || existing?.status || 'Present';
    const rawStatusPapa = initialStatus || existing?.status_papa || (existing?.status && existing.status !== 'Absent' ? existing.status : 'Present');

    const rawWorkDone = existing?.work_done || '';
    const withoutPunches = rawWorkDone
        .replace(/🕒?\s*In:\s*\d{1,2}:\d{2}\s*(?:AM|PM)?(?:\s*\|\s*Out:\s*\d{1,2}:\d{2}\s*(?:AM|PM)?)?/gi, '')
        .trim();
    const has2xTag = /\[2x\s*OT\]|\[OT:2\]|\[2x\]|\(2x\s*OT\)/i.test(withoutPunches);
    const cleanWork = withoutPunches.replace(/\[2x\s*OT\]\s*/gi, '').replace(/\[1\.5x\s*OT\]\s*/gi, '').trim();

    let inIso = existing?.punch_in || '';
    let outIso = existing?.punch_out || '';

    if (!inIso && rawWorkDone) {
        const inMatch = rawWorkDone.match(/In:\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i);
        if (inMatch) inIso = parseTimeToIso(inMatch[1], date) || '';
    }
    if (!outIso && rawWorkDone) {
        const outMatch = rawWorkDone.match(/Out:\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i);
        if (outMatch) outIso = parseTimeToIso(outMatch[1], date) || '';
    }

    return {
        worked_for: workedForVal,
        work_done: cleanWork,
        status: rawStatus.startsWith('Overtime') ? 'Overtime' : rawStatus,
        status_papa: rawStatusPapa.startsWith('Overtime') ? 'Overtime' : rawStatusPapa,
        ot_mult: (rawStatus.includes('2') || has2xTag) ? '2' : '1.5',
        ot_mult_papa: (rawStatusPapa.includes('2') || has2xTag) ? '2' : '1.5',
        punch_in_time: inIso ? getIstTimeInput(inIso) : '',
        punch_out_time: outIso ? getIstTimeInput(outIso) : '',
        punch_in_display: formatPunchTime(inIso),
        punch_out_display: formatPunchTime(outIso),
        raw_punch_in: inIso,
        raw_punch_out: outIso
    };
}

/**
 * Shared modal for creating or editing a staff member's attendance record on a specific date.
 */
export default function AttendanceModal({
    staff,
    date,
    existingRecord,
    initialStatus,
    defaultWorkedFor = 'Me',
    showDate = false,
    onClose,
    onSave
}: AttendanceModalProps) {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [saving, setSaving] = useState(false);
    const [modalData, setModalData] = useState(() =>
        buildInitialModalState(existingRecord, date, defaultWorkedFor, initialStatus)
    );

    useEffect(() => {
        setModalData(buildInitialModalState(existingRecord, date, defaultWorkedFor, initialStatus));
    }, [staff?.id, date, existingRecord, initialStatus, defaultWorkedFor]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (textareaRef.current) {
                textareaRef.current.focus();
                const len = textareaRef.current.value.length;
                textareaRef.current.setSelectionRange(len, len);
            }
        }, 30);
        return () => clearTimeout(timer);
    }, [staff?.id, date]);

    const handleConfirm = async () => {
        if (!staff || saving) return;

        const finalStatus = modalData.worked_for === 'Papa' ? 'Absent' : (modalData.status.startsWith('Overtime') ? 'Overtime' : modalData.status);
        const finalStatusPapa = modalData.worked_for === 'Me' ? 'Absent' : (modalData.status_papa.startsWith('Overtime') ? 'Overtime' : modalData.status_papa);

        const cleanWork = modalData.work_done.replace(/\[2x\s*OT\]\s*/gi, '').replace(/\[1\.5x\s*OT\]\s*/gi, '').trim();
        let finalWorkDone = cleanWork;

        const is2xMe = (modalData.worked_for === 'Me' || modalData.worked_for === 'Both') && finalStatus === 'Overtime' && modalData.ot_mult === '2';
        const is2xPapa = (modalData.worked_for === 'Papa' || modalData.worked_for === 'Both') && finalStatusPapa === 'Overtime' && modalData.ot_mult_papa === '2';

        if (is2xMe || is2xPapa) {
            finalWorkDone = cleanWork ? `[2x OT] ${cleanWork}` : '[2x OT]';
        }

        let finalPunchIn: string | undefined = modalData.raw_punch_in || undefined;
        if (modalData.punch_in_time) {
            finalPunchIn = `${date}T${modalData.punch_in_time}:00+05:30`;
        } else if (modalData.punch_in_time === '') {
            finalPunchIn = undefined;
        }

        let finalPunchOut: string | undefined = modalData.raw_punch_out || undefined;
        if (modalData.punch_out_time) {
            finalPunchOut = `${date}T${modalData.punch_out_time}:00+05:30`;
        } else if (modalData.punch_out_time === '') {
            finalPunchOut = undefined;
        }

        const updatedRecord: AttendanceModalRecord = {
            staff_id: String(staff.id),
            date,
            status: finalStatus,
            worked_for: modalData.worked_for,
            work_done: finalWorkDone,
            status_papa: finalStatusPapa,
            punch_in: finalPunchIn,
            punch_out: finalPunchOut
        };

        setSaving(true);
        try {
            await onSave(updatedRecord);
        } finally {
            setSaving(false);
        }
    };

    const renderStatusButtons = (currentVal: string, onChange: (val: string) => void) => (
        <div className="flex gap-2">
            {['Present', 'Half-Day', 'Absent', 'Overtime'].map(status => {
                let colorClass = 'bg-white/5 text-gray-400 hover:bg-white/10';
                if (currentVal === status) {
                    if (status === 'Present') colorClass = 'bg-green-500 text-black font-bold shadow-lg shadow-green-500/20';
                    if (status === 'Half-Day') colorClass = 'bg-yellow-500 text-black font-bold shadow-lg shadow-yellow-500/20';
                    if (status === 'Absent') colorClass = 'bg-red-500 text-black font-bold shadow-lg shadow-red-500/20';
                    if (status === 'Overtime') colorClass = 'bg-purple-500 text-black font-bold shadow-lg shadow-purple-500/20';
                }
                return (
                    <button
                        key={status}
                        type="button"
                        onClick={() => onChange(status)}
                        className={`flex-1 py-2 text-xs rounded-lg transition-all cursor-pointer ${colorClass}`}
                    >
                        {status}
                    </button>
                );
            })}
        </div>
    );

    const renderBothStatusButtons = (currentVal: string, onChange: (val: string) => void) => (
        <div className="flex gap-2">
            {[
                { label: '1 Day', value: 'Present', color: 'bg-green-500 text-black font-bold shadow-lg shadow-green-500/20' },
                { label: 'Half Day', value: 'Half-Day', color: 'bg-yellow-500 text-black font-bold shadow-lg shadow-yellow-500/20' },
                { label: 'Overtime', value: 'Overtime', color: 'bg-purple-500 text-black font-bold shadow-lg shadow-purple-500/20' }
            ].map(opt => {
                const colorClass = currentVal === opt.value ? opt.color : 'bg-white/5 text-gray-400 hover:bg-white/10';
                return (
                    <button
                        key={opt.value}
                        type="button"
                        onClick={() => onChange(opt.value)}
                        className={`flex-1 py-2 text-xs rounded-lg transition-all cursor-pointer ${colorClass}`}
                    >
                        {opt.label}
                    </button>
                );
            })}
        </div>
    );

    const renderOvertimeRadio = (selectedMult: string, onSelect: (val: string) => void, namePrefix: string) => (
        <div className="flex items-center justify-between bg-purple-500/10 border border-purple-500/30 rounded-xl px-4 py-2.5 mt-1 animate-in fade-in duration-200">
            <span className="text-xs font-semibold text-purple-300 flex items-center gap-1.5">
                <Zap size={13} className="text-purple-400" /> Overtime Multiplier:
            </span>
            <div className="flex items-center gap-5">
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer text-purple-200 hover:text-white">
                    <input
                        type="radio"
                        name={`${namePrefix}_ot_mult`}
                        value="1.5"
                        checked={selectedMult === '1.5'}
                        onChange={() => onSelect('1.5')}
                        className="accent-purple-500 h-4 w-4 cursor-pointer"
                    />
                    <span>1.5 Days</span>
                </label>
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer text-purple-200 hover:text-white">
                    <input
                        type="radio"
                        name={`${namePrefix}_ot_mult`}
                        value="2"
                        checked={selectedMult === '2'}
                        onChange={() => onSelect('2')}
                        className="accent-purple-500 h-4 w-4 cursor-pointer"
                    />
                    <span>2 Days</span>
                </label>
            </div>
        </div>
    );

    return (
        <div
            className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
            onClick={onClose}
        >
            <div
                className="bg-[#0a0a0a] border border-white/10 p-4 sm:p-6 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl flex flex-col gap-4"
                onClick={e => e.stopPropagation()}
            >
                <div className="flex items-start justify-between gap-2">
                    <div>
                        <h2 className="text-lg sm:text-xl font-bold text-white">Mark Attendance</h2>
                        <p className="text-xs sm:text-sm text-gray-400">
                            {staff.name} ({staff.role})
                            {showDate && <span className="text-[var(--accent)] font-mono ml-2">• {date}</span>}
                        </p>
                    </div>
                </div>

                {/* Worked For Radio Group */}
                <div className="flex flex-col gap-2">
                    <label className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Worked For</label>
                    <div className="flex gap-6 bg-white/5 p-3 rounded-xl border border-white/5">
                        {['Me', 'Papa', 'Both'].map(option => (
                            <label key={option} className="flex items-center gap-2 cursor-pointer text-sm text-white">
                                <input
                                    type="radio"
                                    name="worked_for"
                                    value={option}
                                    checked={modalData.worked_for === option}
                                    onChange={e => {
                                        const newWorkedFor = e.target.value;
                                        setModalData(prev => {
                                            let newStatus = prev.status;
                                            let newStatusPapa = prev.status_papa;
                                            let newOtMult = prev.ot_mult;
                                            let newOtMultPapa = prev.ot_mult_papa;

                                            const activeStatus = prev.worked_for === 'Papa' ? prev.status_papa : prev.status;
                                            const activeMult = prev.worked_for === 'Papa' ? prev.ot_mult_papa : prev.ot_mult;
                                            const fallback = activeStatus && activeStatus !== 'Absent' ? activeStatus : 'Present';

                                            if (newWorkedFor === 'Papa') {
                                                if (newStatusPapa === 'Absent' || !newStatusPapa || prev.worked_for === 'Me') {
                                                    newStatusPapa = fallback;
                                                    newOtMultPapa = activeMult;
                                                }
                                            } else if (newWorkedFor === 'Me') {
                                                if (newStatus === 'Absent' || !newStatus || prev.worked_for === 'Papa') {
                                                    newStatus = fallback;
                                                    newOtMult = activeMult;
                                                }
                                            } else if (newWorkedFor === 'Both') {
                                                if (newStatus === 'Absent' || !newStatus) newStatus = fallback;
                                                if (newStatusPapa === 'Absent' || !newStatusPapa) newStatusPapa = fallback;
                                                newOtMult = activeMult;
                                                newOtMultPapa = activeMult;
                                            }

                                            return {
                                                ...prev,
                                                worked_for: newWorkedFor,
                                                status: newStatus,
                                                status_papa: newStatusPapa,
                                                ot_mult: newOtMult,
                                                ot_mult_papa: newOtMultPapa
                                            };
                                        });
                                    }}
                                    className="accent-[var(--accent)] h-4 w-4 cursor-pointer"
                                />
                                <span>{option}</span>
                            </label>
                        ))}
                    </div>
                </div>

                {/* Attendance Status Buttons */}
                {modalData.worked_for === 'Me' && (
                    <div className="flex flex-col gap-2">
                        <label className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Attendance Status (Me)</label>
                        {renderStatusButtons(modalData.status, val => setModalData(prev => ({ ...prev, status: val })))}
                        {modalData.status === 'Overtime' && renderOvertimeRadio(modalData.ot_mult, val => setModalData(prev => ({ ...prev, ot_mult: val })), 'me')}
                    </div>
                )}

                {modalData.worked_for === 'Papa' && (
                    <div className="flex flex-col gap-2">
                        <label className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Attendance Status (Papa)</label>
                        {renderStatusButtons(modalData.status_papa, val => setModalData(prev => ({ ...prev, status_papa: val })))}
                        {modalData.status_papa === 'Overtime' && renderOvertimeRadio(modalData.ot_mult_papa, val => setModalData(prev => ({ ...prev, ot_mult_papa: val })), 'papa')}
                    </div>
                )}

                {modalData.worked_for === 'Both' && (
                    <div className="flex flex-col gap-3 bg-white/5 p-3 rounded-xl border border-white/5">
                        <div className="flex flex-col gap-1.5">
                            <label className="text-xs text-green-400 uppercase tracking-wider font-semibold">Mine Attendance Status (Me)</label>
                            {renderBothStatusButtons(modalData.status, val => setModalData(prev => ({ ...prev, status: val })))}
                            {modalData.status === 'Overtime' && renderOvertimeRadio(modalData.ot_mult, val => setModalData(prev => ({ ...prev, ot_mult: val })), 'both_me')}
                        </div>
                        <div className="flex flex-col gap-1.5 border-t border-white/5 pt-3">
                            <label className="text-xs text-blue-400 uppercase tracking-wider font-semibold">Papa's Attendance Status</label>
                            {renderBothStatusButtons(modalData.status_papa, val => setModalData(prev => ({ ...prev, status_papa: val })))}
                            {modalData.status_papa === 'Overtime' && renderOvertimeRadio(modalData.ot_mult_papa, val => setModalData(prev => ({ ...prev, ot_mult_papa: val })), 'both_papa')}
                        </div>
                    </div>
                )}

                {/* Clocked In / Clocked Out Fields */}
                <div className="flex flex-col gap-2.5 bg-white/5 p-3.5 rounded-xl border border-white/10">
                    <label className="text-xs text-gray-400 uppercase tracking-wider font-semibold flex items-center gap-1.5">
                        <Clock size={13} className="text-emerald-400" />
                        Clock In & Out Time
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {/* Clock In */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs">
                                <span className="text-emerald-400 font-semibold flex items-center gap-1.5">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                                    Clocked In
                                </span>
                                {modalData.punch_in_time && (
                                    <button
                                        type="button"
                                        onClick={() => setModalData(prev => ({
                                            ...prev,
                                            punch_in_time: '',
                                            punch_in_display: '',
                                            raw_punch_in: '',
                                            status: prev.punch_out_time ? calculateAttendanceFromTimes('', prev.punch_out_time, 'Absent') : 'Absent',
                                            status_papa: prev.worked_for === 'Papa' || prev.worked_for === 'Both' ? 'Absent' : prev.status_papa
                                        }))}
                                        className="text-[11px] text-gray-400 hover:text-red-400 hover:underline cursor-pointer"
                                    >
                                        Clear
                                    </button>
                                )}
                            </div>
                            <div className="flex items-center gap-2 bg-black/50 border border-white/10 rounded-xl px-3 py-2 focus-within:border-emerald-500/50">
                                <input
                                    type="time"
                                    value={modalData.punch_in_time}
                                    onChange={e => {
                                        const val = e.target.value;
                                        const newStatus = calculateAttendanceFromTimes(val, modalData.punch_out_time, modalData.status);
                                        setModalData(prev => ({
                                            ...prev,
                                            punch_in_time: val,
                                            punch_in_display: val ? formatPunchTime(`${date}T${val}:00+05:30`) : '',
                                            status: newStatus,
                                            status_papa: prev.worked_for === 'Papa' || prev.worked_for === 'Both' ? newStatus : prev.status_papa
                                        }));
                                    }}
                                    className="w-full bg-transparent text-white font-mono text-sm focus:outline-none [color-scheme:dark] cursor-pointer"
                                />
                            </div>
                            {modalData.punch_in_display && (
                                <span className="text-[10px] text-gray-500 font-mono">
                                    Recorded: {modalData.punch_in_display}
                                </span>
                            )}
                        </div>

                        {/* Clock Out */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-xs">
                                <span className="text-red-400 font-semibold flex items-center gap-1.5">
                                    <span className="w-1.5 h-1.5 rounded-full bg-red-400"></span>
                                    Clocked Out
                                </span>
                                {modalData.punch_out_time && (
                                    <button
                                        type="button"
                                        onClick={() => setModalData(prev => {
                                            const newStatus = prev.punch_in_time ? 'Present' : 'Absent';
                                            return {
                                                ...prev,
                                                punch_out_time: '',
                                                punch_out_display: '',
                                                raw_punch_out: '',
                                                status: newStatus,
                                                status_papa: prev.worked_for === 'Papa' || prev.worked_for === 'Both' ? newStatus : prev.status_papa
                                            };
                                        })}
                                        className="text-[11px] text-gray-400 hover:text-red-400 hover:underline cursor-pointer"
                                    >
                                        Clear
                                    </button>
                                )}
                            </div>
                            <div className="flex items-center gap-2 bg-black/50 border border-white/10 rounded-xl px-3 py-2 focus-within:border-red-500/50">
                                <input
                                    type="time"
                                    value={modalData.punch_out_time}
                                    onChange={e => {
                                        const val = e.target.value;
                                        const newStatus = calculateAttendanceFromTimes(modalData.punch_in_time, val, modalData.status);
                                        setModalData(prev => ({
                                            ...prev,
                                            punch_out_time: val,
                                            punch_out_display: val ? formatPunchTime(`${date}T${val}:00+05:30`) : '',
                                            status: newStatus,
                                            status_papa: prev.worked_for === 'Papa' || prev.worked_for === 'Both' ? newStatus : prev.status_papa
                                        }));
                                    }}
                                    className="w-full bg-transparent text-white font-mono text-sm focus:outline-none [color-scheme:dark] cursor-pointer"
                                />
                            </div>
                            {modalData.punch_out_display && (
                                <span className="text-[10px] text-gray-500 font-mono">
                                    Recorded: {modalData.punch_out_display}
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                {/* Work Done Text Area */}
                <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                        <label className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Work Done (Notes)</label>
                        <span className="text-[10px] text-gray-500 font-mono">Press Enter to confirm</span>
                    </div>
                    <textarea
                        ref={textareaRef}
                        autoFocus
                        placeholder="What work did they perform today?"
                        className="bg-white/5 border border-white/10 rounded-xl px-4 py-3 h-24 resize-none text-sm focus:outline-none focus:border-[var(--accent)] focus:bg-white/10 transition-colors text-white"
                        value={modalData.work_done}
                        onChange={e => setModalData(prev => ({ ...prev, work_done: e.target.value }))}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                handleConfirm();
                            } else if (e.key === 'Escape') {
                                e.preventDefault();
                                onClose();
                            }
                        }}
                    />
                </div>

                {/* Modal Action Buttons */}
                <div className="flex gap-3 mt-2">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={saving}
                        className="flex-1 py-3 text-gray-400 hover:text-white transition-colors text-sm font-semibold cursor-pointer disabled:opacity-50"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={handleConfirm}
                        disabled={saving}
                        className="flex-1 bg-[var(--accent)] text-black font-bold rounded-xl py-3 hover:opacity-90 transition-opacity text-sm shadow-lg shadow-[var(--accent)]/10 cursor-pointer disabled:opacity-50"
                    >
                        {saving ? 'Saving...' : 'Confirm'}
                    </button>
                </div>
            </div>
        </div>
    );
}

export function isWorkingStatus(status?: string | null): boolean {
    if (!status) return false;
    return status === 'Present' || status === 'Half-Day' || status === 'Half Day' || status.startsWith('Overtime');
}

export function hasWorkingAttendance(records: any[], staffId: string | number): boolean {
    const idStr = String(staffId);
    return (records || []).some((r: any) => {
        if (String(r.staff_id) !== idStr) return false;
        const workedFor = r.worked_for || 'Me';
        const workedMe = (workedFor === 'Me' || workedFor === 'Both') && isWorkingStatus(r.status);
        const workedPapa = (workedFor === 'Papa' || workedFor === 'Both') && isWorkingStatus(r.status_papa);
        return workedMe || workedPapa;
    });
}

export function isDateAfterTermination(staff: any, dateStr: string): boolean {
    if (!staff?.status?.startsWith('Terminated')) return false;
    const termDateStr = staff.status.split(':')[1];
    return !termDateStr || dateStr >= termDateStr;
}

export function isStaffVisibleInMonthCalendar(staff: any, monthAttendance: any[]): boolean {
    const isInactive = staff?.status?.startsWith('Terminated') || staff?.status?.startsWith('On Leave');
    if (!isInactive) return true;
    return hasWorkingAttendance(monthAttendance, staff.id);
}

export function formatPunchTime(ts?: string): string {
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
}

/**
 * Rounds hours based on tenth position (> 0.5 rounds up, <= 0.5 rounds down):
 * e.g. 2.6 -> 3, 2.5 -> 2
 */
export function roundHoursForAttendance(hours: number): number {
    const floor = Math.floor(hours);
    const decimal = Math.round((hours - floor) * 10) / 10;
    return decimal > 0.5 ? floor + 1 : floor;
}

/**
 * Maps total working hours to attendance status & overtime multiplier using 4h (+/- 1h) blocks:
 * - < 3 hrs: Absent
 * - 3 - 6 hrs: Half-Day (0.5x)
 * - 7 - 10 hrs: Present (1x)
 * - 11 - 14 hrs: Overtime (1.5x)
 * - >= 15 hrs: Overtime (2x)
 */
export function calculateAttendanceDetailsFromHours(totalHours: number): {
    status: 'Absent' | 'Half-Day' | 'Present' | 'Overtime';
    otMult: '1.5' | '2';
} {
    const rounded = roundHoursForAttendance(totalHours);
    if (rounded < 3) return { status: 'Absent', otMult: '1.5' };
    if (rounded < 7) return { status: 'Half-Day', otMult: '1.5' };
    if (rounded <= 10) return { status: 'Present', otMult: '1.5' };
    if (rounded <= 14) return { status: 'Overtime', otMult: '1.5' };
    return { status: 'Overtime', otMult: '2' };
}

/**
 * Returns sort priority: Available (0) > On Leave (1) > Terminated (2).
 */
export function getStaffStatusSortRank(staff: any): number {
    if (staff?.status?.startsWith('Terminated')) return 2;
    if (staff?.status?.startsWith('On Leave')) return 1;
    return 0;
}

/**
 * Sorts staff by status priority (Available > On Leave > Terminated), then alphabetically (A-Z).
 */
export function compareStaffByStatusAndName(a: any, b: any): number {
    const rankDiff = getStaffStatusSortRank(a) - getStaffStatusSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    return (a?.name || '').localeCompare(b?.name || '', undefined, { sensitivity: 'base' });
}


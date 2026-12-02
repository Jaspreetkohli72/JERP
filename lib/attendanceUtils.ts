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


// Deliberately return counts, not student identifiers, across the HTTP boundary.
export const attendanceSummaryQuery = `
  SELECT COUNT(*) AS enrolled,
    COUNT(CASE WHEN a.state='present' THEN 1 END) AS present,
    COUNT(CASE WHEN a.state='absent' THEN 1 END) AS absent
  FROM learner AS l
  LEFT JOIN attendance AS a
    ON a.school=l.school AND a.learner=l.id AND a.day=?
  WHERE l.school=? AND l.class=? AND l.state='enrolled'`;

export function toAttendanceSummary({enrolled,present,absent}) {
  return {status:'ok', enrolled, present, absent, unrecorded:enrolled-present-absent};
}

/**
 * GET /api/reports/classes/:classId/missing.pdf?groupBy=assignment|student — every past-due assignment that a
 * student hasn't turned in, grouped by assignment (who still owes each one) or by student (what each one still owes).
 * Each group is its own table, so its heading repeats when a long group runs onto the next page.
 */
import type { Content, Size, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { formatScore } from '../common.js';
import type { MissingEntry, MissingGroupBy, MissingReport } from './data.js';
import { dateFormats, formatDuration, plural, type DateFormats } from './format.js';
import {
  COLORS,
  countCard,
  dataTable,
  emptyNote,
  reportDocument,
  statCards,
  studentNameCell,
  th,
  titleBlock,
  type ReportContext,
  type StatCard,
} from './pdf.js';

const GROUPING_LABEL: Record<MissingGroupBy, string> = {
  assignment: 'Grouped by assignment',
  student: 'Grouped by student',
};

/** Consecutive entries with the same key, in order. */
function groups(entries: readonly MissingEntry[], key: (entry: MissingEntry) => number): MissingEntry[][] {
  const result: MissingEntry[][] = [];
  for (const entry of entries) {
    const last = result.at(-1);
    if (last && key(last[0]) === key(entry)) last.push(entry);
    else result.push([entry]);
  }
  return result;
}

function remindersCell(entry: MissingEntry): TableCell {
  const sent = entry.remindersSent;
  return sent ? { text: String(sent), alignment: 'center' } : { text: '0', alignment: 'center', color: COLORS.faint };
}

/** One table per assignment: the students who haven't turned it in. */
function byAssignment(report: MissingReport, dates: DateFormats): Content[] {
  return groups(report.entries, (e) => e.assignment.id).map((group) => {
    const { assignment, overdueSeconds } = group[0];
    const note = [
      `Due ${dates.dateTime(assignment.dueAt)}`,
      `${formatScore(assignment.points)} points`,
      `overdue ${formatDuration(overdueSeconds)}`,
      `${group.length} of ${plural(report.studentCount, 'student')} missing`,
    ].join(' · ');
    const header = [
      th('#', 'right'),
      th('Student'),
      th('Email'),
      ...(report.remindersUsed ? [th('Reminders sent', 'center')] : []),
    ];
    const body = group.map((entry, i): TableCell[] => [
      { text: String(i + 1), alignment: 'right', color: COLORS.muted },
      studentNameCell(entry.student.name, entry.student.pending),
      { text: entry.student.email, color: COLORS.muted },
      ...(report.remindersUsed ? [remindersCell(entry)] : []),
    ]);
    const widths: Size[] = [18, '*', '*', ...(report.remindersUsed ? [74] : [])];
    return { ...dataTable(header, body, { title: assignment.title, note, widths }), margin: [0, 0, 0, 6] };
  });
}

/** One table per student: the past-due assignments they haven't turned in. */
function byStudent(report: MissingReport, dates: DateFormats): Content[] {
  return groups(report.entries, (e) => e.student.id).map((group) => {
    const { student } = group[0];
    const points = group.reduce((sum, e) => sum + e.assignment.points, 0);
    const note = [
      ...(student.pending ? ["Invited · hasn't signed up yet"] : []),
      student.email,
      `${group.length} missing`,
      `${formatScore(points)} points`,
    ].join(' · ');
    const header = [
      th('Assignment'),
      th('Due'),
      th('Overdue by'),
      th('Points', 'right'),
      ...(report.remindersUsed ? [th('Reminders sent', 'center')] : []),
    ];
    const body = group.map((entry): TableCell[] => [
      { text: entry.assignment.title, bold: true },
      { text: dates.shortDateTime(entry.assignment.dueAt) },
      { text: formatDuration(entry.overdueSeconds) },
      { text: formatScore(entry.assignment.points), alignment: 'right' },
      ...(report.remindersUsed ? [remindersCell(entry)] : []),
    ]);
    const widths: Size[] = ['*', 92, 64, 44, ...(report.remindersUsed ? [74] : [])];
    return { ...dataTable(header, body, { title: student.name, note, widths }), margin: [0, 0, 0, 6] };
  });
}

function summaryCards(report: MissingReport): Content {
  const students = new Set(report.entries.map((e) => e.student.id)).size;
  const assignments = new Set(report.entries.map((e) => e.assignment.id)).size;
  const cards: StatCard[] = [
    countCard('Missing', report.entries.length, COLORS.late, 'past due, not turned in'),
    {
      label: 'Students',
      value: `${students} of ${report.studentCount}`,
      color: students ? COLORS.late : undefined,
      detail: 'with missing work',
    },
    {
      label: 'Assignments',
      value: `${assignments} of ${report.pastDueCount}`,
      detail: report.pastDueCount === 1 ? 'past-due assignment' : 'past-due assignments',
    },
  ];
  if (report.remindersUsed) {
    const sent = report.entries.reduce((sum, e) => sum + e.remindersSent, 0);
    cards.push({ label: 'Reminders sent', value: String(sent), detail: 'emails about this missing work' });
  }
  return statCards(cards);
}

function body(report: MissingReport, dates: DateFormats): Content {
  if (report.studentCount === 0) return emptyNote('No students are enrolled in this class yet.');
  if (report.assignmentCount === 0) return emptyNote('This class has no assignments yet.');
  if (report.pastDueCount === 0) return emptyNote('No assignments are past due yet, so nothing is missing.');
  if (report.entries.length === 0) {
    return emptyNote('Nothing is missing: every student has turned in every past-due assignment.');
  }
  return report.groupBy === 'assignment' ? byAssignment(report, dates) : byStudent(report, dates);
}

export function missingWorkPdf(report: MissingReport, ctx: ReportContext): TDocumentDefinitions {
  const dates = dateFormats();
  const grouping = GROUPING_LABEL[report.groupBy];
  const content: Content = [
    titleBlock(`${ctx.className} — Missing work`, [
      [`Teacher: ${ctx.teacherName}`, plural(report.studentCount, 'student'), grouping].join(' · '),
      `Generated ${dates.generated(ctx.generatedAt)}`,
    ]),
    summaryCards(report),
    {
      text: 'Past-due assignments with nothing turned in. Work turned in late is not listed; students can still turn in missing work.',
      style: 'small',
      margin: [0, 0, 0, 4],
    },
    body(report, dates),
  ];
  return reportDocument({
    title: `Missing work - ${ctx.className}`,
    bandTitle: 'Missing work',
    footerNote: `${ctx.className} · ${grouping} · Generated ${dates.generated(ctx.generatedAt)}`,
    content,
    ctx,
  });
}

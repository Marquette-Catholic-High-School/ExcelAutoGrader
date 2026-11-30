/**
 * Missing work: past-due assignments that a student hasn't turned in.
 *
 * GET /api/reports/classes/:classId/missing.pdf?groupBy=assignment|student — the whole class, grouped by assignment
 * (who still owes each one) or by student (what each one still owes). Each group is its own table, so its heading
 * repeats when a long group runs onto the next page.
 *
 * GET /api/reports/classes/:classId/students/:studentId/missing.pdf — one student's missing work, and
 * GET /api/reports/classes/:classId/students/missing.pdf — the same page for every student with missing work, each
 * starting on a new page (to print and hand out).
 *
 * GET /api/reports/assignments/:assignmentId/missing.pdf — the students who haven't turned in one assignment, and
 * GET /api/reports/classes/:classId/assignments/missing.pdf — the same page for every past-due assignment that
 * someone still owes, each starting on a new page.
 */
import type { Content, ContentSection, Size, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { formatScore } from '../common.js';
import type {
  AssignmentMissingReport,
  MissingEntry,
  MissingGroupBy,
  MissingReport,
  StudentMissingReport,
} from './data.js';
import { dateFormats, formatDuration, plural, type DateFormats } from './format.js';
import {
  bandHeader,
  COLORS,
  countCard,
  dataTable,
  emptyNote,
  pageFooter,
  reportDocument,
  statCards,
  studentNameCell,
  th,
  titleBlock,
  type ReportContext,
  type StatCard,
} from './pdf.js';

const BAND_TITLE = 'Missing work';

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
      text:
        'Past-due assignments with nothing turned in. Work turned in late is not listed; students can still turn in ' +
        'missing work.',
      style: 'small',
      margin: [0, 0, 0, 4],
    },
    body(report, dates),
  ];
  return reportDocument({
    title: `Missing work - ${ctx.className}`,
    bandTitle: BAND_TITLE,
    footerNote: `${ctx.className} · ${grouping} · Generated ${dates.generated(ctx.generatedAt)}`,
    content,
    ctx,
  });
}

/* ------------------------------------------------------------------ */
/* One student                                                        */
/* ------------------------------------------------------------------ */

function studentCards(report: StudentMissingReport): Content {
  const { entries } = report;
  const points = entries.reduce((sum, e) => sum + e.assignment.points, 0);
  const oldest = entries.reduce((max, e) => Math.max(max, e.overdueSeconds), 0);
  const cards: StatCard[] = [
    countCard('Missing', entries.length, COLORS.late, `of ${plural(report.pastDueCount, 'past-due assignment')}`),
    {
      label: 'Points missing',
      value: formatScore(points),
      color: points ? COLORS.late : undefined,
      detail: `of ${formatScore(report.pastDuePoints)} points due so far`,
    },
    entries.length
      ? { label: 'Most overdue', value: formatDuration(oldest), detail: 'since the due date' }
      : { label: 'Most overdue', value: '—', detail: 'nothing overdue' },
  ];
  if (report.remindersUsed) {
    const sent = entries.reduce((sum, e) => sum + e.remindersSent, 0);
    cards.push({ label: 'Reminders sent', value: String(sent), detail: 'emails about this work' });
  }
  return statCards(cards);
}

function studentTable(report: StudentMissingReport, dates: DateFormats): Content {
  const header = [
    th('#', 'right'),
    th('Assignment'),
    th('Due'),
    th('Overdue by'),
    th('Points', 'right'),
    ...(report.remindersUsed ? [th('Reminders sent', 'center')] : []),
  ];
  const body = report.entries.map((entry, i): TableCell[] => [
    { text: String(i + 1), alignment: 'right', color: COLORS.muted },
    { text: entry.assignment.title, bold: true },
    { text: dates.shortDateTime(entry.assignment.dueAt) },
    { text: formatDuration(entry.overdueSeconds) },
    { text: formatScore(entry.assignment.points), alignment: 'right' },
    ...(report.remindersUsed ? [remindersCell(entry)] : []),
  ]);
  const widths: Size[] = [18, '*', 92, 64, 44, ...(report.remindersUsed ? [74] : [])];
  return dataTable(header, body, { title: 'Missing assignments', widths });
}

function studentBody(report: StudentMissingReport, dates: DateFormats): Content {
  if (report.assignmentCount === 0) return emptyNote('This class has no assignments yet.');
  if (report.pastDueCount === 0) return emptyNote('No assignments are past due yet, so nothing is missing.');
  if (report.entries.length === 0) {
    return emptyNote(`Nothing is missing: ${report.student.name} has turned in every past-due assignment.`);
  }
  return [
    {
      text:
        'These assignments are past due and nothing has been turned in for them yet. Late work can still be turned ' +
        'in.',
      style: 'small',
      margin: [0, 0, 0, 2],
    },
    studentTable(report, dates),
  ];
}

/** The body of one student's missing-work page (shared by the single and the page-per-student PDF). */
function studentContent(report: StudentMissingReport, ctx: ReportContext, dates: DateFormats): Content {
  const { student } = report;
  return [
    titleBlock(
      student.name,
      [
        student.email,
        `${ctx.className} · Teacher: ${ctx.teacherName}`,
        `Generated ${dates.generated(ctx.generatedAt)}`,
      ],
      student.pending ? "INVITED · HASN'T SIGNED UP YET" : undefined,
    ),
    studentCards(report),
    studentBody(report, dates),
  ];
}

const studentFooter = (report: StudentMissingReport, ctx: ReportContext) =>
  `${report.student.name} · ${ctx.className} · Missing work`;

export function studentMissingPdf(report: StudentMissingReport, ctx: ReportContext): TDocumentDefinitions {
  const dates = dateFormats();
  return reportDocument({
    title: `Missing work - ${report.student.name} - ${ctx.className}`,
    bandTitle: BAND_TITLE,
    footerNote: studentFooter(report, ctx),
    content: studentContent(report, ctx, dates),
    ctx,
  });
}

/**
 * A page (or more) for each student who has missing work, each in its own section (new page, footer naming the
 * student). Students with nothing missing are left out; when that is everyone, one page says so.
 */
export function studentMissingPagesPdf(
  reports: readonly StudentMissingReport[],
  ctx: ReportContext,
): TDocumentDefinitions {
  const dates = dateFormats();
  const owing = reports.filter((r) => r.entries.length > 0);
  const summary = (note: string): Content => [
    titleBlock(`${ctx.className} — Missing work`, [
      [`Teacher: ${ctx.teacherName}`, plural(reports.length, 'student'), 'One page per student'].join(' · '),
      `Generated ${dates.generated(ctx.generatedAt)}`,
    ]),
    emptyNote(note),
  ];
  let content: Content;
  if (reports.length === 0) content = summary('No students are enrolled in this class yet.');
  else if (reports[0].assignmentCount === 0) content = summary('This class has no assignments yet.');
  else if (reports[0].pastDueCount === 0) content = summary('No assignments are past due yet, so nothing is missing.');
  else if (owing.length === 0) {
    content = summary('Nothing is missing: every student has turned in every past-due assignment.');
  } else {
    content = owing.map(
      (report): ContentSection => ({
        section: studentContent(report, ctx, dates),
        header: bandHeader(BAND_TITLE),
        footer: pageFooter(studentFooter(report, ctx), false),
      }),
    );
  }
  return reportDocument({
    title: `Missing work - All students - ${ctx.className}`,
    bandTitle: BAND_TITLE,
    footerNote: `${ctx.className} · Missing work · Generated ${dates.generated(ctx.generatedAt)}`,
    content,
    ctx,
  });
}

/* ------------------------------------------------------------------ */
/* One assignment                                                     */
/* ------------------------------------------------------------------ */

function assignmentCards(report: AssignmentMissingReport, dates: DateFormats): Content {
  const { entries, pastDue, studentCount, submitted, late } = report;
  const ofStudents = `of ${plural(studentCount, 'student')}`;
  const cards: StatCard[] = [
    pastDue
      ? countCard('Missing', entries.length, COLORS.late, ofStudents)
      : countCard('Not turned in', entries.length, COLORS.warn, ofStudents),
    {
      label: 'Turned in',
      value: `${submitted} of ${studentCount}`,
      detail: late ? `${late} late` : submitted ? 'all on time' : 'nothing yet',
    },
    pastDue
      ? { label: 'Overdue', value: formatDuration(report.overdueSeconds), detail: 'since the due date' }
      : {
          label: 'Due in',
          value: formatDuration(-report.overdueSeconds),
          detail: dates.shortDateTime(report.assignment.dueAt),
        },
  ];
  if (pastDue && report.remindersUsed) {
    const sent = entries.reduce((sum, e) => sum + e.remindersSent, 0);
    cards.push({ label: 'Reminders sent', value: String(sent), detail: 'emails about this assignment' });
  }
  return statCards(cards);
}

function assignmentTable(report: AssignmentMissingReport): Content {
  const reminders = report.pastDue && report.remindersUsed;
  const header = [th('#', 'right'), th('Student'), th('Email'), ...(reminders ? [th('Reminders sent', 'center')] : [])];
  const body = report.entries.map((entry, i): TableCell[] => [
    { text: String(i + 1), alignment: 'right', color: COLORS.muted },
    studentNameCell(entry.student.name, entry.student.pending),
    { text: entry.student.email, color: COLORS.muted },
    ...(reminders ? [remindersCell(entry)] : []),
  ]);
  const widths: Size[] = [18, '*', '*', ...(reminders ? [74] : [])];
  return dataTable(header, body, { title: report.pastDue ? 'Missing' : 'Not turned in yet', widths });
}

function assignmentBody(report: AssignmentMissingReport): Content {
  if (report.studentCount === 0) return emptyNote('No students are enrolled in this class yet.');
  if (report.entries.length === 0) {
    return emptyNote(
      report.pastDue
        ? 'Nothing is missing: every student has turned this assignment in.'
        : 'Every student has already turned this assignment in.',
    );
  }
  const note = report.pastDue
    ? "These students haven't turned this assignment in. Late work can still be turned in."
    : "Not due yet, so nothing is missing. These students haven't turned it in so far.";
  return [{ text: note, style: 'small', margin: [0, 0, 0, 2] }, assignmentTable(report)];
}

/** The body of one assignment's missing-work page (shared by the single and the page-per-assignment PDF). */
function assignmentContent(report: AssignmentMissingReport, ctx: ReportContext, dates: DateFormats): Content {
  const { assignment } = report;
  const mode = assignment.gradingMode === 'auto' ? 'Autograded' : 'Graded by hand';
  return [
    titleBlock(assignment.title, [
      `${ctx.className} · Teacher: ${ctx.teacherName}`,
      `Due ${dates.dateTime(assignment.dueAt)} · ${formatScore(assignment.points)} points · ${mode}`,
      `Generated ${dates.generated(ctx.generatedAt)}`,
    ]),
    assignmentCards(report, dates),
    assignmentBody(report),
  ];
}

const assignmentFooter = (report: AssignmentMissingReport, ctx: ReportContext) =>
  `${report.assignment.title} · ${ctx.className} · Missing work`;

export function assignmentMissingPdf(report: AssignmentMissingReport, ctx: ReportContext): TDocumentDefinitions {
  const dates = dateFormats();
  return reportDocument({
    title: `Missing work - ${report.assignment.title} - ${ctx.className}`,
    bandTitle: BAND_TITLE,
    footerNote: assignmentFooter(report, ctx),
    content: assignmentContent(report, ctx, dates),
    ctx,
  });
}

/**
 * A page (or more) for each past-due assignment that someone hasn't turned in, in due-date order, each in its own
 * section. Assignments that aren't due yet or that everyone turned in are left out; when that is all of them, one
 * page says so.
 */
export function assignmentMissingPagesPdf(
  reports: readonly AssignmentMissingReport[],
  ctx: ReportContext,
): TDocumentDefinitions {
  const dates = dateFormats();
  const pastDue = reports.filter((r) => r.pastDue);
  const owed = pastDue.filter((r) => r.entries.length > 0);
  const summary = (note: string): Content => [
    titleBlock(`${ctx.className} — Missing work`, [
      [`Teacher: ${ctx.teacherName}`, plural(reports.length, 'assignment'), 'One page per assignment'].join(' · '),
      `Generated ${dates.generated(ctx.generatedAt)}`,
    ]),
    emptyNote(note),
  ];
  let content: Content;
  if (reports.length === 0) content = summary('This class has no assignments yet.');
  else if (reports[0].studentCount === 0) content = summary('No students are enrolled in this class yet.');
  else if (pastDue.length === 0) content = summary('No assignments are past due yet, so nothing is missing.');
  else if (owed.length === 0) {
    content = summary('Nothing is missing: every student has turned in every past-due assignment.');
  } else {
    content = owed.map(
      (report): ContentSection => ({
        section: assignmentContent(report, ctx, dates),
        header: bandHeader(BAND_TITLE),
        footer: pageFooter(assignmentFooter(report, ctx), false),
      }),
    );
  }
  return reportDocument({
    title: `Missing work - All assignments - ${ctx.className}`,
    bandTitle: BAND_TITLE,
    footerNote: `${ctx.className} · Missing work · Generated ${dates.generated(ctx.generatedAt)}`,
    content,
    ctx,
  });
}

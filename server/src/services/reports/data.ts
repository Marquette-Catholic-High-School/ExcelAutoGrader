/**
 * The numbers behind the PDF reports. Statuses, lateness and scores come from the submission and gradebook
 * services, so a report always agrees with what the app shows; this module only adds them up.
 */
import type {
  AssignmentSummary,
  GradebookResponse,
  StudentInfo,
  SubmissionDetail,
  TeacherRowStatus,
} from '../../../../shared/types.js';
import { all, type AssignmentRow } from '../../db.js';
import { classRoster } from '../assignments.js';
import { idList, isPastDue } from '../common.js';
import { readConfig } from '../config.js';
import { buildGradebook } from '../gradebook.js';
import { latestDetailRows, teacherRowStatus, toSubmissionDetail } from '../submissions.js';
import {
  mostMissedCells,
  scoreDistribution,
  scoreStats,
  studentSummary,
  type MissedCell,
  type ScoreStats,
  type StudentSummary,
  type SummaryRow,
} from './stats.js';

/* ------------------------------------------------------------------ */
/* Assignment report                                                  */
/* ------------------------------------------------------------------ */

export interface AssignmentReportRow {
  student: StudentInfo;
  status: TeacherRowStatus;
  /** The latest attempt, or null when the student hasn't submitted. */
  latest: SubmissionDetail | null;
  attempts: number;
}

export interface AssignmentReport {
  assignment: AssignmentRow;
  pastDue: boolean;
  rows: AssignmentReportRow[];
  counts: {
    enrolled: number;
    submitted: number;
    onTime: number;
    late: number;
    /** Enrolled students with no submission (whether or not the assignment is past due). */
    notSubmitted: number;
    needsGrading: number;
  };
  /** Final scores (points) of the latest submissions that have one. */
  stats: ScoreStats | null;
  distribution: number[];
  /** Most-missed cells for autograded assignments (see mostMissedCells), null for manual ones. */
  missedCells: MissedCell[] | null;
}

export function assignmentReport(assignment: AssignmentRow, now = Date.now()): AssignmentReport {
  const config = readConfig(assignment);
  const latest = new Map(latestDetailRows(assignment.id).map((row) => [row.student_id, row]));
  const rows: AssignmentReportRow[] = classRoster(assignment.class_id).map((student) => {
    const row = latest.get(student.id);
    return {
      student,
      status: teacherRowStatus(row),
      latest: row ? toSubmissionDetail(row, assignment, 'teacher', config) : null,
      attempts: row?.attempt_count ?? 0,
    };
  });

  const submitted = rows.flatMap((r) => (r.latest ? [r.latest] : []));
  const scores = submitted.flatMap((s) => (s.finalScore === null ? [] : [s.finalScore]));
  const late = submitted.filter((s) => s.late).length;
  return {
    assignment,
    pastDue: isPastDue(assignment.due_at, now),
    rows,
    counts: {
      enrolled: rows.length,
      submitted: submitted.length,
      onTime: submitted.length - late,
      late,
      notSubmitted: rows.length - submitted.length,
      needsGrading: rows.filter((r) => r.status === 'needs_grading').length,
    },
    stats: scoreStats(scores),
    distribution: scoreDistribution(scores, assignment.points),
    missedCells: assignment.grading_mode === 'auto' ? mostMissedCells(submitted) : null,
  };
}

/* ------------------------------------------------------------------ */
/* Student reports                                                    */
/* ------------------------------------------------------------------ */

export interface StudentReportRow extends SummaryRow {
  /** Teacher feedback on the latest submission ('' when none). */
  feedback: string;
}

export interface StudentReport {
  student: StudentInfo;
  /** Every assignment of the class in due-date order. */
  rows: StudentReportRow[];
  summary: StudentSummary;
}

function feedbackBySubmission(submissionIds: readonly number[]): Map<number, string> {
  if (submissionIds.length === 0) return new Map();
  const rows = all<{ id: number; feedback: string }>(
    `SELECT id, feedback FROM submissions WHERE id IN (SELECT value FROM json_each(?)) AND feedback <> ''`,
    idList(submissionIds),
  );
  return new Map(rows.map((r) => [r.id, r.feedback]));
}

/**
 * Reports for the given enrolled students (default: the whole roster, sorted by name), from one gradebook.
 * Ids that aren't enrolled are skipped.
 */
export function studentReports(classId: number, studentIds?: readonly number[], now = Date.now()): StudentReport[] {
  const book = buildGradebook(classId);
  const wanted = studentIds ? new Set(studentIds) : null;
  const students = wanted ? book.students.filter((s) => wanted.has(s.id)) : book.students;
  const submissionIds = students.flatMap((s) =>
    Object.values(book.cells[s.id] ?? {}).flatMap((c) => (c.submissionId === null ? [] : [c.submissionId])),
  );
  const feedback = feedbackBySubmission(submissionIds);
  return students.map((student) => {
    const rows = book.assignments.map((assignment) => {
      const cell = book.cells[student.id][assignment.id];
      return {
        assignment,
        cell,
        pastDue: isPastDue(assignment.dueAt, now),
        feedback: (cell.submissionId !== null && feedback.get(cell.submissionId)) || '',
      };
    });
    return { student, rows, summary: studentSummary(rows) };
  });
}

/* ------------------------------------------------------------------ */
/* Gradebook                                                          */
/* ------------------------------------------------------------------ */

export interface GradebookReport {
  book: GradebookResponse;
  /** Past-due flags by assignment id. */
  pastDue: Map<number, boolean>;
  /** By student id. */
  students: Map<number, StudentSummary>;
  /** Final scores of each assignment's scored submissions. */
  assignmentStats: Map<number, ScoreStats | null>;
}

export function gradebookReport(classId: number, now = Date.now()): GradebookReport {
  const book = buildGradebook(classId);
  const pastDue = new Map(book.assignments.map((a) => [a.id, isPastDue(a.dueAt, now)]));
  const students = new Map(
    book.students.map((s) => {
      const cells = book.cells[s.id];
      const rows = book.assignments.map((a) => ({ assignment: a, cell: cells[a.id], pastDue: pastDue.get(a.id)! }));
      return [s.id, studentSummary(rows)];
    }),
  );
  const scores = (id: number) => book.students.flatMap((s) => book.cells[s.id][id].finalScore ?? []);
  const assignmentStats = new Map(book.assignments.map((a) => [a.id, scoreStats(scores(a.id))]));
  return { book, pastDue, students, assignmentStats };
}

/* ------------------------------------------------------------------ */
/* Missing work                                                       */
/* ------------------------------------------------------------------ */

export type MissingGroupBy = 'assignment' | 'student';
export const MISSING_GROUP_BY: readonly MissingGroupBy[] = ['assignment', 'student'];

/** One past-due assignment that one enrolled student hasn't turned in (late work that was turned in isn't one). */
export interface MissingEntry {
  student: StudentInfo;
  assignment: AssignmentSummary;
  /** Seconds since the due date. */
  overdueSeconds: number;
  /** Overdue reminder emails that went out to the student about this assignment. */
  remindersSent: number;
}

export interface MissingReport {
  groupBy: MissingGroupBy;
  studentCount: number;
  assignmentCount: number;
  /** Assignments whose due date has passed. */
  pastDueCount: number;
  /**
   * In the order the PDF lists them: by assignment (due-date order), then student (by name) for 'assignment';
   * by student, then assignment for 'student'. Consecutive entries with the same assignment/student form a group.
   */
  entries: MissingEntry[];
  /** True once any overdue reminder has gone out in this class (the PDF shows a reminders column only then). */
  remindersUsed: boolean;
}

/** Sent overdue reminders in the class, by "assignmentId:studentId". */
function sentReminders(classId: number): Map<string, number> {
  const rows = all<{ assignment_id: number; user_id: number; sent: number }>(
    `SELECT o.assignment_id, o.user_id, COUNT(*) AS sent
       FROM email_outbox o JOIN assignments a ON a.id = o.assignment_id
      WHERE a.class_id = ? AND o.kind = 'overdue' AND o.state = 'sent' AND o.user_id IS NOT NULL
      GROUP BY o.assignment_id, o.user_id`,
    classId,
  );
  return new Map(rows.map((r) => [`${r.assignment_id}:${r.user_id}`, r.sent]));
}

/** The class's gradebook with what the missing-work reports need from it. */
function missingWork(classId: number, now: number) {
  const book = buildGradebook(classId);
  const pastDue = book.assignments.filter((a) => isPastDue(a.dueAt, now));
  const reminders = sentReminders(classId);
  /** [the entry] when the student hasn't turned in the (past-due) assignment, else []. */
  const entry = (student: StudentInfo, assignment: AssignmentSummary): MissingEntry[] => {
    if (book.cells[student.id][assignment.id].status !== 'missing') return [];
    return [
      {
        student,
        assignment,
        overdueSeconds: (now - Date.parse(assignment.dueAt)) / 1000,
        remindersSent: reminders.get(`${assignment.id}:${student.id}`) ?? 0,
      },
    ];
  };
  return { book, pastDue, remindersUsed: reminders.size > 0, entry };
}

/** Every past-due assignment an enrolled student has nothing turned in for ("Missing" in the gradebook). */
export function missingReport(classId: number, groupBy: MissingGroupBy, now = Date.now()): MissingReport {
  const { book, pastDue, remindersUsed, entry } = missingWork(classId, now);
  const entries =
    groupBy === 'assignment'
      ? pastDue.flatMap((a) => book.students.flatMap((s) => entry(s, a)))
      : book.students.flatMap((s) => pastDue.flatMap((a) => entry(s, a)));
  return {
    groupBy,
    studentCount: book.students.length,
    assignmentCount: book.assignments.length,
    pastDueCount: pastDue.length,
    entries,
    remindersUsed,
  };
}

/** One student's missing work in a class (the single-student PDF and the page-per-student PDF). */
export interface StudentMissingReport {
  student: StudentInfo;
  /** The student's missing assignments in due-date order. */
  entries: MissingEntry[];
  assignmentCount: number;
  pastDueCount: number;
  /** Points of all past-due assignments (what the student could have turned in so far). */
  pastDuePoints: number;
  remindersUsed: boolean;
}

/**
 * Missing work of the given enrolled students (default: the whole roster, sorted by name), including students with
 * nothing missing. Ids that aren't enrolled are skipped.
 */
export function studentMissingReports(
  classId: number,
  studentIds?: readonly number[],
  now = Date.now(),
): StudentMissingReport[] {
  const { book, pastDue, remindersUsed, entry } = missingWork(classId, now);
  const wanted = studentIds ? new Set(studentIds) : null;
  const students = wanted ? book.students.filter((s) => wanted.has(s.id)) : book.students;
  const pastDuePoints = pastDue.reduce((sum, a) => sum + a.points, 0);
  return students.map((student) => ({
    student,
    entries: pastDue.flatMap((a) => entry(student, a)),
    assignmentCount: book.assignments.length,
    pastDueCount: pastDue.length,
    pastDuePoints,
    remindersUsed,
  }));
}

/** One assignment's missing work (the single-assignment PDF and the page-per-assignment PDF). */
export interface AssignmentMissingReport {
  assignment: AssignmentSummary;
  pastDue: boolean;
  /** Seconds since the due date (negative while the assignment isn't due yet). */
  overdueSeconds: number;
  studentCount: number;
  /** Enrolled students who turned something in, and how many of those turned it in late. */
  submitted: number;
  late: number;
  /**
   * Enrolled students with nothing turned in, by name: missing once the assignment is past due, "not turned in yet"
   * before that.
   */
  entries: MissingEntry[];
  remindersUsed: boolean;
}

/** The given assignments of the class (default: all of them, in due-date order). Other ids are skipped. */
export function assignmentMissingReports(
  classId: number,
  assignmentIds?: readonly number[],
  now = Date.now(),
): AssignmentMissingReport[] {
  const { book, remindersUsed, entry } = missingWork(classId, now);
  const wanted = assignmentIds ? new Set(assignmentIds) : null;
  const assignments = wanted ? book.assignments.filter((a) => wanted.has(a.id)) : book.assignments;
  return assignments.map((assignment) => {
    const cells = book.students.map((s) => book.cells[s.id][assignment.id]);
    return {
      assignment,
      pastDue: isPastDue(assignment.dueAt, now),
      overdueSeconds: (now - Date.parse(assignment.dueAt)) / 1000,
      studentCount: book.students.length,
      submitted: cells.filter((c) => c.status !== 'missing').length,
      late: cells.filter((c) => c.late).length,
      entries: book.students.flatMap((s) => entry(s, assignment)),
      remindersUsed,
    };
  });
}

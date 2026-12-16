const ExcelJS = require("exceljs");
const { averageToHalf } = require("./halfMarks");
const { monthAverage } = require("./weekScores");
const { ABSENT, WITHDRAWN } = require("./absentMark");

// Mirrors the paper "سجل رصد درجات فصل" register the school already uses on
// paper — weeks (or a month's worth of weeks) as column groups, students as
// rows — but built from the system's own live data instead of copied out by
// hand. Covers the four categories the system tracks per week: مواظبة
// وسلوك، تقييم أسبوعي، واجب منزلي، كراسة الحصة. A month is the school's:
// four school weeks in a row (utils/schoolMonths.js).

const HEADER_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF1E3A8A" },
};
const HEADER_FONT = { color: { argb: "FFFFFFFF" }, bold: true };
const THIN_BORDER = {
  top: { style: "thin" },
  left: { style: "thin" },
  bottom: { style: "thin" },
  right: { style: "thin" },
};

const formatDateAr = (date) => {
  const d = new Date(date);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
};

const baseSheet = (workbook, title) =>
  workbook.addWorksheet(title, { views: [{ rightToLeft: true }] });

// The fixed wording carried by the school's own paper register, so a
// printed export can be filed and signed exactly like the handwritten one.
// The directorate line is left blank because the system doesn't hold it —
// better an obvious blank to fill in by hand than a wrong name in print.
const SIGNATURE_LABELS = ["معلم المادة", "موجه المادة", "مدير المدرسة"];

// A classroom is often already named "فصل 1/1", so blindly prefixing the
// label produced "فصل فصل 1/1" in print.
const withLabel = (label, value) => {
  const text = (value || "").trim();

  if (!text) return `${label} ....................`;

  return text.startsWith(label) ? text : `${label} ${text}`;
};

// A blank the teacher fills in by hand.
const BLANK = "....................";

// Writes the two identifying lines above the table and returns the row the
// table itself should start on.
const writeHeaderBlock = (sheet, totalCols, { title, subtitle }) => {
  const line = (rowNumber, value, options = {}) => {
    sheet.mergeCells(rowNumber, 1, rowNumber, totalCols);
    const cell = sheet.getCell(rowNumber, 1);
    cell.value = value;
    cell.font = { bold: true, size: options.size || 11 };
    cell.alignment = { horizontal: options.align || "center", vertical: "middle" };
    sheet.getRow(rowNumber).height = options.height || 20;
  };

  line(1, "إدارة .................... التعليمية", { align: "right" });
  line(2, `مدرسة ${BLANK}`, { align: "right" });
  line(3, title, { size: 14, height: 26 });
  line(4, subtitle, { size: 11 });

  return 6;
};

// The three signature lines the paper register ends with — all left blank,
// since they are signed by hand once the sheet is printed.
const writeSignatureBlock = (sheet, totalCols, lastDataRow) => {
  const rowNumber = lastDataRow + 2;
  const row = sheet.getRow(rowNumber);
  const span = Math.max(1, Math.floor(totalCols / SIGNATURE_LABELS.length));

  SIGNATURE_LABELS.forEach((label, index) => {
    const from = index * span + 1;
    const to = index === SIGNATURE_LABELS.length - 1 ? totalCols : from + span - 1;

    if (to > from) sheet.mergeCells(rowNumber, from, rowNumber, to);

    const cell = sheet.getCell(rowNumber, from);
    cell.value = `${label}: ${BLANK}`;
    cell.font = { bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle" };
  });

  row.height = 30;
};

const styleHeaderCell = (cell) => {
  cell.fill = HEADER_FILL;
  cell.font = HEADER_FONT;
  cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  cell.border = THIN_BORDER;
};

const styleDataCell = (cell, { bold = false } = {}) => {
  cell.alignment = { horizontal: "center", vertical: "middle" };
  cell.border = THIN_BORDER;
  if (bold) cell.font = { bold: true };
};

// Averages print as a whole mark or a half (utils/halfMarks).
const average = averageToHalf;

// A week's mark as the register prints it: the number, «غ» for a pupil who
// was away (utils/absentMark.js) — still a 0 in the total beside it — or «م»
// for one منقطع, which the total leaves out. A week all م has no total: م.
const markCell = (entry, key) => {
  if (key === "total") return entry.withdrawnWeek ? WITHDRAWN : entry.total;
  if (entry.withdrawn?.[key]) return WITHDRAWN;
  return entry.absent?.[key] ? ABSENT : entry[key];
};

// A pupil's average over weeks: the number, or «م» when every week they have
// is م (utils/weekScores.js monthAverage leaves those out).
const averageCell = (value, entries) =>
  value === null && entries.some((e) => e?.withdrawnWeek) ? WITHDRAWN : value;

// The columns taken off the week for the class (utils/markingSkips.js) —
// the same for every pupil on the sheet — and what the week is out of.
const weekShape = (scores, weekTotal) => {
  const first = Object.values(scores || {})[0] || {};
  return { skipped: new Set(first.skipped || []), outOf: first.outOf ?? weekTotal };
};

// A column's heading: its maximum, or that it was taken off that week.
const partHeader = (label, max, skipped) => (skipped ? `${label} — مترفع` : `${label} (${max})`);

exports.buildWeeklyRegisterWorkbook = ({
  subjectName,
  classroomName,
  weekStart,
  students,
  scores,
}) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = baseSheet(workbook, "سجل الأسبوع");

  const { skipped, outOf } = weekShape(scores, 25);
  const columns = [
    "م",
    "الاسم",
    partHeader("مواظبة وسلوك", 5, skipped.has("attendanceScore")),
    partHeader("تقييم أسبوعي", 10, skipped.has("weeklyEvalScore")),
    partHeader("واجب منزلي", 5, skipped.has("homeworkScore")),
    partHeader("كراسة الحصة", 5, skipped.has("classworkScore")),
    `الإجمالي (${outOf})`,
  ];

  sheet.columns = columns.map((_, i) => ({
    width: i === 0 ? 5 : i === 1 ? 28 : 18,
  }));

  const headerRowNumber = writeHeaderBlock(sheet, columns.length, {
    title: `سجل رصد درجات ${withLabel("فصل", classroomName)}`,
    subtitle: `المادة: ${subjectName} — أسبوع ${formatDateAr(weekStart)}`,
  });

  const headerRow = sheet.getRow(headerRowNumber);
  columns.forEach((header, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = header;
    styleHeaderCell(cell);
  });
  headerRow.height = 26;

  students.forEach((student, index) => {
    const row = sheet.getRow(headerRowNumber + 1 + index);
    const entry = scores[student._id.toString()] || {};
    const values = [
      index + 1,
      `${student.firstName} ${student.lastName}`,
      markCell(entry, "attendanceScore") ?? "-",
      markCell(entry, "weeklyEvalScore") ?? "-",
      markCell(entry, "homeworkScore") ?? "-",
      markCell(entry, "classworkScore") ?? "-",
      markCell(entry, "total") ?? "-",
    ];

    values.forEach((value, i) => {
      const cell = row.getCell(i + 1);
      cell.value = value;
      styleDataCell(cell, { bold: i === 1 || i === values.length - 1 });
    });

    row.height = 20;
  });

  writeSignatureBlock(sheet, columns.length, headerRowNumber + students.length);

  return workbook;
};

// A school month (utils/schoolMonths.js) by name and the school days it
// covers: "الشهر الأول (من 2026/09/20 إلى 2026/10/15)".
const monthTitle = (month) =>
  `${month.label} (من ${formatDateAr(month.from)} إلى ${formatDateAr(month.to)})`;

// `weeklyScores` is the month's four weeks; a week with nothing recorded yet
// has `scores: null`, prints as dashes and stays out of the averages.
exports.buildMonthlyRegisterWorkbook = ({
  subjectName,
  classroomName,
  month,
  students,
  weeklyScores,
}) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = baseSheet(workbook, "سجل الشهر");

  const subCols = ["مواظبة", "تقييم", "واجب", "كراسة", "إجمالي"];
  // RTL layout, rightmost first: م | الاسم | week1(5) | week2(5) | ... |
  // متوسط الأسابيع(5) | المجموع
  const totalCols =
    2 + weeklyScores.length * subCols.length + subCols.length + 1;

  sheet.columns = Array.from({ length: totalCols }, (_, i) => ({
    width: i === 0 ? 5 : i === 1 ? 26 : 11,
  }));

  // Two rows of column headings, so the table starts one row lower than the
  // weekly sheet's single header row.
  const headerTop = writeHeaderBlock(sheet, totalCols, {
    title: `سجل رصد درجات ${withLabel("فصل", classroomName)}`,
    subtitle: `المادة: ${subjectName} — ${monthTitle(month)}`,
  });
  const headerBottom = headerTop + 1;
  const firstDataRow = headerTop + 2;

  sheet.mergeCells(headerTop, 1, headerBottom, 1);
  const serialCell = sheet.getCell(headerTop, 1);
  serialCell.value = "م";
  styleHeaderCell(serialCell);

  sheet.mergeCells(headerTop, 2, headerBottom, 2);
  const nameCell = sheet.getCell(headerTop, 2);
  nameCell.value = "الاسم";
  styleHeaderCell(nameCell);

  let col = 3;
  weeklyScores.forEach(({ weekStart }, wIdx) => {
    sheet.mergeCells(headerTop, col, headerTop, col + subCols.length - 1);
    const groupCell = sheet.getCell(headerTop, col);
    groupCell.value = `الأسبوع ${wIdx + 1} (${formatDateAr(weekStart)})`;
    styleHeaderCell(groupCell);

    subCols.forEach((label, i) => {
      const cell = sheet.getCell(headerBottom, col + i);
      cell.value = label;
      styleHeaderCell(cell);
    });

    col += subCols.length;
  });

  sheet.mergeCells(headerTop, col, headerTop, col + subCols.length - 1);
  const avgGroupCell = sheet.getCell(headerTop, col);
  avgGroupCell.value = "متوسط الأسابيع";
  styleHeaderCell(avgGroupCell);

  subCols.forEach((label, i) => {
    const cell = sheet.getCell(headerBottom, col + i);
    cell.value = label;
    styleHeaderCell(cell);
  });
  col += subCols.length;

  sheet.mergeCells(headerTop, col, headerBottom, col);
  const totalHeaderCell = sheet.getCell(headerTop, col);
  totalHeaderCell.value = "المجموع";
  styleHeaderCell(totalHeaderCell);

  sheet.getRow(headerTop).height = 26;
  sheet.getRow(headerBottom).height = 20;

  students.forEach((student, sIdx) => {
    const key = student._id.toString();
    const row = sheet.getRow(firstDataRow + sIdx);
    let c = 1;

    const serial = row.getCell(c++);
    serial.value = sIdx + 1;
    styleDataCell(serial);

    const nameCell = row.getCell(c++);
    nameCell.value = `${student.firstName} ${student.lastName}`;
    styleDataCell(nameCell, { bold: true });

    const attendanceValues = [];
    const weeklyEvalValues = [];
    const homeworkValues = [];
    const classworkValues = [];
    const weekEntries = [];

    weeklyScores.forEach(({ scores }) => {
      const entry = (scores && scores[key]) || {};

      [
        markCell(entry, "attendanceScore"),
        markCell(entry, "weeklyEvalScore"),
        markCell(entry, "homeworkScore"),
        markCell(entry, "classworkScore"),
        markCell(entry, "total"),
      ].forEach((value) => {
        const cell = row.getCell(c++);
        cell.value = value ?? "-";
        styleDataCell(cell);
      });

      if (!scores) return;
      // A «م» is no mark: it stays out of the column's average.
      const counted = (column) => (entry.withdrawn?.[column] ? null : entry[column]);
      attendanceValues.push(counted("attendanceScore"));
      weeklyEvalValues.push(counted("weeklyEvalScore"));
      homeworkValues.push(counted("homeworkScore"));
      classworkValues.push(counted("classworkScore"));
      weekEntries.push(entry);
    });

    // Each column's average as a whole mark or a half, and the total the sum
    // of those — so the row adds up as it prints (9.5 + 4.5 … = the total).
    const averages = [attendanceValues, weeklyEvalValues, homeworkValues, classworkValues].map(average);
    const present = averages.filter((value) => value !== null);
    const avgTotal = averageCell(present.length ? present.reduce((a, b) => a + b, 0) : null, weekEntries);

    [...averages, avgTotal].forEach((value) => {
      const cell = row.getCell(c++);
      cell.value = value ?? "-";
      styleDataCell(cell, { bold: true });
    });

    const totalCell = row.getCell(c++);
    totalCell.value = avgTotal ?? "-";
    styleDataCell(totalCell, { bold: true });

    row.height = 20;
  });

  writeSignatureBlock(sheet, totalCols, firstDataRow + students.length - 1);

  return workbook;
};

// ---------------------------------------------------------------------------
// The weekly40 register (utils/gradebook.js) — مدارس المستقبل's preparatory
// form, column for column: a week is الواجب المنزلي 10 + تقييم أسبوعي 20 +
// مواظبة وسلوك 10 = 40; a month is its weeks and their average; a term is
// its months' averages, two tests of 15, أعمال السنة out of 70 and the
// number of days absent.
// ---------------------------------------------------------------------------

const WEEK40_PARTS = [
  { key: "homeworkScore", label: "الواجب المنزلي", max: 10 },
  { key: "weeklyEvalScore", label: "تقييم أسبوعي", max: 20 },
  { key: "attendanceScore", label: "مواظبة وسلوك", max: 10 },
  { key: "total", label: "المجموع", max: 40 },
];

const ORDINALS = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس"];

// A table whose header runs over two rows: a group spans its sub-columns
// on the top row, and a lone column is merged down through both. Returns
// the first data row. `groups` is [{ label, subs: [{ label }] }] or
// [{ label, width }] for a single column.
const writeTwoRowHeader = (sheet, headerTop, groups) => {
  const headerBottom = headerTop + 1;
  let col = 1;

  groups.forEach((group) => {
    if (group.subs) {
      if (group.subs.length > 1) {
        sheet.mergeCells(headerTop, col, headerTop, col + group.subs.length - 1);
      }
      const top = sheet.getCell(headerTop, col);
      top.value = group.label;
      styleHeaderCell(top);
      group.subs.forEach((sub, i) => {
        const cell = sheet.getCell(headerBottom, col + i);
        cell.value = sub.label;
        styleHeaderCell(cell);
      });
      col += group.subs.length;
    } else {
      sheet.mergeCells(headerTop, col, headerBottom, col);
      const cell = sheet.getCell(headerTop, col);
      cell.value = group.label;
      styleHeaderCell(cell);
      col += 1;
    }
  });

  sheet.getRow(headerTop).height = 26;
  sheet.getRow(headerBottom).height = 34;
  return headerBottom + 1;
};

const countColumns = (groups) =>
  groups.reduce((n, g) => n + (g.subs ? g.subs.length : 1), 0);

const writeStudentRows = (sheet, firstDataRow, students, valuesFor) => {
  students.forEach((student, index) => {
    const row = sheet.getRow(firstDataRow + index);
    const values = [
      index + 1,
      `${student.firstName} ${student.lastName}`,
      ...valuesFor(student._id.toString()),
    ];
    values.forEach((value, i) => {
      const cell = row.getCell(i + 1);
      cell.value = value === null || value === undefined ? "-" : value;
      styleDataCell(cell, { bold: i === 1 });
    });
    row.height = 20;
  });
};

const withMax = (label, max) => `${label} (${max})`;

exports.buildWeek40Workbook = ({ subjectName, classroomName, weekStart, students, scores }) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = baseSheet(workbook, "سجل الأسبوع");

  const { skipped, outOf } = weekShape(scores, 40);
  const groups = [
    { label: "م" },
    { label: "الاسم" },
    ...WEEK40_PARTS.map((p) => ({
      label: p.key === "total" ? withMax(p.label, outOf) : partHeader(p.label, p.max, skipped.has(p.key)),
    })),
  ];
  const totalCols = countColumns(groups);
  sheet.columns = Array.from({ length: totalCols }, (_, i) => ({
    width: i === 0 ? 5 : i === 1 ? 28 : 16,
  }));

  const headerTop = writeHeaderBlock(sheet, totalCols, {
    title: `سجل رصد الدرجات ${withLabel("فصل", classroomName)}`,
    subtitle: `المادة: ${subjectName} — أسبوع ${formatDateAr(weekStart)}`,
  });
  const firstDataRow = writeTwoRowHeader(sheet, headerTop, groups);

  writeStudentRows(sheet, firstDataRow, students, (key) => {
    const entry = scores[key] || {};
    return WEEK40_PARTS.map((p) => markCell(entry, p.key));
  });

  writeSignatureBlock(sheet, totalCols, firstDataRow + students.length - 1);
  return workbook;
};

exports.buildMonth40Workbook = ({
  subjectName,
  classroomName,
  month,
  students,
  weeklyScores,
}) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = baseSheet(workbook, "سجل الشهر");

  const groups = [
    { label: "م" },
    { label: "الاسم" },
    ...weeklyScores.map(({ weekStart }, i) => ({
      label: `${ORDINALS[i] || i + 1} — ${formatDateAr(weekStart)}`,
      subs: WEEK40_PARTS.map((p) => ({ label: withMax(p.label, p.max) })),
    })),
    { label: withMax("المتوسط", 40) },
  ];
  const totalCols = countColumns(groups);
  sheet.columns = Array.from({ length: totalCols }, (_, i) => ({
    width: i === 0 ? 5 : i === 1 ? 26 : 10,
  }));

  const headerTop = writeHeaderBlock(sheet, totalCols, {
    title: `سجل رصد الدرجات ${withLabel("فصل", classroomName)}`,
    subtitle: `المادة: ${subjectName} — ${monthTitle(month)}`,
  });
  const firstDataRow = writeTwoRowHeader(sheet, headerTop, groups);

  writeStudentRows(sheet, firstDataRow, students, (key) => {
    const cells = [];
    const weeks = [];
    weeklyScores.forEach(({ weekStart, scores }) => {
      const entry = (scores && scores[key]) || {};
      WEEK40_PARTS.forEach((p) => cells.push(markCell(entry, p.key)));
      if (scores) weeks.push({ weekStart, ...entry });
    });
    // A week with no تقييم أسبوعي doesn't pull the month down for it.
    cells.push(averageCell(monthAverage(weeks, "weekly40"), weeks));
    return cells;
  });

  writeSignatureBlock(sheet, totalCols, firstDataRow + students.length - 1);
  return workbook;
};

exports.buildTerm40Workbook = ({
  subjectName,
  classroomName,
  term,
  academicYear,
  students,
  months,
  rows,
  lump = false,
}) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = baseSheet(workbook, "أعمال السنة");

  // A subject marked by the term (utils/lumpMarks.js) has no weeks: its
  // أعمال السنة is one typed mark out of 40, and the 70 is its total.
  const groups = [
    { label: "م" },
    { label: "الاسم" },
    lump
      ? { label: withMax("أعمال السنة", 40) }
      : {
          label: "متوسط الأسابيع",
          subs: [
            ...months.map((m) => ({ label: withMax(m.label, 40) })),
            { label: withMax("المتوسط", 40) },
          ],
        },
    {
      label: "الاختبارات",
      subs: [{ label: withMax("الأول", 15) }, { label: withMax("الثاني", 15) }],
    },
    { label: withMax("مجموع الاختبار", 30) },
    { label: withMax(lump ? "المجموع" : "أعمال السنة", 70) },
    { label: "عدد أيام الغياب" },
  ];
  const totalCols = countColumns(groups);
  sheet.columns = Array.from({ length: totalCols }, (_, i) => ({
    width: i === 0 ? 5 : i === 1 ? 26 : 12,
  }));

  const headerTop = writeHeaderBlock(sheet, totalCols, {
    title: `سجل رصد الدرجات ${withLabel("فصل", classroomName)} — الترم ${term === 1 ? "الأول" : "الثاني"}`,
    subtitle: `المادة: ${subjectName} — العام الدراسي ${academicYear}`,
  });
  const firstDataRow = writeTwoRowHeader(sheet, headerTop, groups);

  writeStudentRows(sheet, firstDataRow, students, (key) => {
    const r = rows[key] || {};
    // «م» where the pupil, منقطع, has no mark (utils/term40.js).
    const w = r.withdrawn || {};
    const test = (n) => (w[`test${n}`] ? WITHDRAWN : r.absent?.[`test${n}`] ? ABSENT : r[`test${n}`]);
    return [
      ...months.map((m) => (w[`month${m.month}`] ? WITHDRAWN : r.monthAverages?.[m.month] ?? null)),
      w.weeksAverage ? WITHDRAWN : r.absent?.work ? ABSENT : r.weeksAverage,
      test(1),
      test(2),
      w.testsTotal ? WITHDRAWN : r.testsTotal,
      w.yearWork ? WITHDRAWN : r.yearWork,
      r.absentDays,
    ];
  });

  writeSignatureBlock(sheet, totalCols, firstDataRow + students.length - 1);
  return workbook;
};

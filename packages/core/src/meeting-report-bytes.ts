/** Canonical UTF-8 string served by the meeting report download. Preserve all
 * author bytes, including trailing spaces or additional newlines; supply the
 * one final LF missing from the JSON room field when necessary. */
export function publishedMeetingReport(report: string): string {
  return report.endsWith('\n') ? report : report + '\n';
}

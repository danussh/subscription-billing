const fmt = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatDate(date: Date | string): string {
  return fmt.format(typeof date === 'string' ? new Date(date) : date);
}

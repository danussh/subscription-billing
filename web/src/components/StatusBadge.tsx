const LABELS: Record<string, string> = {
  active: 'Active',
  past_due: 'Past due',
  canceled: 'Cancelled',
  open: 'Open',
  paid: 'Paid',
  failed: 'Failed',
  void: 'Void',
  credited: 'Credited',
  succeeded: 'Succeeded',
  pending: 'Pending',
};

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge badge-${status}`}>{LABELS[status] ?? status}</span>;
}

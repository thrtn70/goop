interface SaveSummaryProps {
  id: string;
  count: number;
  backup: boolean;
}

export default function SaveSummary({ id, count, backup }: SaveSummaryProps) {
  return (
    <span id={id} className="text-sm text-fg">
      {`Updates ${count} audio ${count === 1 ? "file" : "files"} in place · backup ${backup ? "on" : "off"}`}
    </span>
  );
}

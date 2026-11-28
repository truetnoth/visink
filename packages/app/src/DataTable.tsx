import type { ReactNode } from "react";
import { useTableColumns } from "./tableColumns";

export function DataTable({ scope, headers, headerLabels, children, className = "", empty }: {
  scope: "entity" | "global" | "localization";
  headers: ReactNode[];
  headerLabels?: string[];
  children: ReactNode;
  className?: string;
  empty?: ReactNode;
}) {
  const columns = useTableColumns(scope);
  return <div className="table-scroll" ref={columns.container}>
    <table className={`logic-table ${className}`}><colgroup>{columns.widths.map((width, index) => <col key={index} style={{ width: `${width * 100}%` }} />)}</colgroup>
      <thead><tr>{headers.map((label, index) => <th key={index}>{label}{index < headers.length - 1 ? columns.handle(index, headerLabels?.[index] ?? (typeof label === "string" ? label : String(index))) : null}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
    {empty}
  </div>;
}

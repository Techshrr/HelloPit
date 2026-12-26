import * as React from "react";
import { cn } from "@/ui/utils/cn";

export interface TableProps extends React.TableHTMLAttributes<HTMLTableElement> {
  wrapperClassName?: string;
}

/**
 * 表格组件：仅表格容器允许横向滚动；表头固定；支持数字右对齐等宽。
 */
export function Table({ className, wrapperClassName, children, ...rest }: TableProps) {
  return (
    <div className={cn("of-table-scroll w-full", wrapperClassName)}>
      <table
        className={cn(
          "w-full border-collapse text-left text-[14px] leading-5 text-[var(--text)]",
          className,
        )}
        {...rest}
      >
        {children}
      </table>
    </div>
  );
}

export function TableHeader({
  className,
  ...rest
}: React.HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead
      className={cn(
        "sticky top-0 z-10 bg-[var(--soft)] text-[13px] text-[var(--muted)]",
        className,
      )}
      {...rest}
    />
  );
}

export function TableBody({
  className,
  ...rest
}: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn("divide-y divide-[var(--border)]", className)} {...rest} />;
}

export function TableRow({
  className,
  ...rest
}: React.HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={cn("of-hover-row", className)} {...rest} />;
}

export interface TableCellProps
  extends React.TdHTMLAttributes<HTMLTableCellElement> {
  numeric?: boolean;
}

export function TableHead({
  numeric = false,
  className,
  ...rest
}: React.ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={cn(
        "border-b border-[var(--border)] px-3.5 py-2.5 font-medium whitespace-nowrap",
        numeric && "text-right of-num",
        className,
      )}
      {...rest}
    />
  );
}

export function TableCell({ numeric = false, className, ...rest }: TableCellProps) {
  return (
    <td
      className={cn(
        "px-3.5 py-2.5 align-middle",
        numeric && "text-right of-num whitespace-nowrap",
        className,
      )}
      {...rest}
    />
  );
}

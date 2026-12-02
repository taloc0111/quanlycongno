import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { EmptyState, TableSkeleton, Pagination } from './Primitives';

/**
 * Theo dõi vùng cuộn ngang: đã cuộn khỏi mép trái chưa, còn cột bên phải không.
 * Dùng để hiện bóng ở cột ghim và vệt mờ ở mép phải (gợi ý "còn cột, cuộn ngang được").
 */
function useScrollEdges(ref, resetKey) {
  const [edges, setEdges] = useState({ left: false, right: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((p) => (p.left === left && p.right === right ? p : { left, right }));
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    update();
    el.addEventListener('scroll', update, { passive: true });
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    } else {
      window.addEventListener('resize', update);
    }
    return () => {
      el.removeEventListener('scroll', update);
      if (ro) ro.disconnect(); else window.removeEventListener('resize', update);
    };
  }, [ref, update, resetKey]);
  return edges;
}

/**
 * Bảng dữ liệu chuẩn.
 *
 * Props:
 *  - columns: [{ key, label, render(row), align ('left'|'right'|'center'), sortable, width, sticky, className, headerClassName, hideBelow ('sm'|'md'|'lg') }]
 *  - rows: mảng dòng của trang hiện tại
 *  - rowKey: (row) => id          (mặc định row.id)
 *  - loading, error, emptyTitle, emptyDescription, emptyAction
 *  - sort: { key, dir }, onSort(key)
 *  - selectable: boolean, selectedIds, onToggleRow(id), onToggleAll(), allSelected, canSelect(row)
 *  - rowClassName(row), onRowClick(row)
 *  - pagination: { page, totalPages, total, pageSize, onChange }
 *  - footer: node (vd dòng tổng)
 *  - mobileCard: (row) => node   nếu có → màn hình < md hiện dạng thẻ thay vì bảng
 *  - dense: boolean
 */
export default function DataTable({
  columns,
  rows,
  rowKey = (r) => r.id,
  loading = false,
  error = '',
  emptyTitle,
  emptyDescription,
  emptyAction,
  emptyIcon,
  sort,
  onSort,
  selectable = false,
  selectedIds = [],
  onToggleRow,
  onToggleAll,
  allSelected = false,
  canSelect = () => true,
  rowClassName,
  onRowClick,
  pagination,
  footer,
  mobileCard,
  dense = false,
  className = '',
}) {
  const alignClass = (a) => (a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left');
  const hideClass = (h) => (h === 'sm' ? 'hidden sm:table-cell' : h === 'md' ? 'hidden md:table-cell' : h === 'lg' ? 'hidden lg:table-cell' : '');
  const padY = dense ? 'py-1.5' : 'py-2.5';

  const body = () => {
    if (loading) return <TableSkeleton cols={Math.min(columns.length, 7)} />;
    if (error) return <div className="px-4 py-6 text-sm text-danger-700">{error}</div>;
    if (!rows.length) {
      return <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={emptyAction} compact />;
    }
    return null;
  };

  const state = body();
  const scrollRef = useRef(null);
  const edges = useScrollEdges(scrollRef, `${state ? 1 : 0}-${rows.length}-${columns.length}`);
  // Cột ghim trái (vd Khách hàng) nằm SAU ô chọn khi bảng có checkbox → lệch 2.5rem, không đè lên nhau.
  const stickyLeft = selectable ? 'left-10' : 'left-0';
  // Nền đặc (không trong suốt) để cột khác cuộn bên dưới không lộ qua; đổi màu cùng nhịp với dòng khi rê chuột.
  const stickyBg = (selectedRow) => `transition-colors ${selectedRow ? 'bg-brand-50' : 'bg-surface group-hover:bg-surface-muted'}`;

  return (
    <div className={`card overflow-hidden ${className}`}>
      {/* Dạng thẻ trên mobile */}
      {mobileCard && !state && (
        <div className="md:hidden divide-y divide-surface-border">
          {rows.map((row) => (
            <div key={rowKey(row)} className="p-3">{mobileCard(row)}</div>
          ))}
        </div>
      )}
      <div className={`relative ${mobileCard && !state ? 'hidden md:block' : ''}`}>
        {/*
          Bảng cao tối đa gần bằng màn hình (từ md trở lên) → thanh cuộn ngang luôn nằm trong tầm nhìn,
          không bị đẩy xuống cuối trang khi có nhiều dòng; tiêu đề cột và dòng tổng ghim lại khi cuộn dọc.
        */}
        <div
          ref={scrollRef}
          data-scrolled={edges.left ? 'true' : undefined}
          tabIndex={state ? undefined : 0}
          role={state ? undefined : 'region'}
          aria-label={state ? undefined : 'Bảng dữ liệu (cuộn ngang để xem thêm cột)'}
          className={`dt-scroll overflow-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30 ${state ? '' : 'md:max-h-[calc(100dvh-8rem)]'}`}
        >
        {state ? state : (
          <table className="w-full min-w-max text-[13.5px]">
            <thead className="sticky top-0 z-20">
              <tr className="bg-surface-muted text-[12px] uppercase tracking-wide text-ink-muted">
                {selectable && (
                  <th className={`sticky left-0 z-10 bg-surface-muted px-3 ${padY} w-10 min-w-[2.5rem]`}>
                    <input
                      type="checkbox"
                      aria-label="Chọn tất cả"
                      checked={allSelected}
                      onChange={onToggleAll}
                      className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500/30 cursor-pointer"
                    />
                  </th>
                )}
                {columns.map((c) => {
                  const active = sort?.key === c.key;
                  const SortIcon = active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
                  return (
                    <th
                      key={c.key}
                      style={c.width ? { width: c.width, minWidth: c.width } : undefined}
                      className={`bg-surface-muted px-3 ${padY} font-semibold whitespace-nowrap ${alignClass(c.align)} ${hideClass(c.hideBelow)} ${c.sticky ? `sticky ${stickyLeft} z-10 dt-sticky-edge` : ''} ${c.headerClassName || ''}`}
                    >
                      {c.sortable && onSort ? (
                        <button
                          type="button"
                          onClick={() => onSort(c.key)}
                          className={`inline-flex items-center gap-1 rounded hover:text-ink transition ${active ? 'text-brand-700' : ''} ${c.align === 'right' ? 'flex-row-reverse' : ''}`}
                        >
                          {c.label}
                          <SortIcon size={12} className={active ? 'opacity-100' : 'opacity-40'} />
                        </button>
                      ) : c.label}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-border">
              {rows.map((row) => {
                const id = rowKey(row);
                const selectedRow = selectable && selectedIds.includes(id);
                return (
                  <tr
                    key={id}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    className={`group transition ${selectedRow ? 'bg-brand-50/60' : 'hover:bg-surface-muted'} ${onRowClick ? 'cursor-pointer' : ''} ${rowClassName ? rowClassName(row) : ''}`}
                  >
                    {selectable && (
                      <td className={`sticky left-0 z-10 ${stickyBg(selectedRow)} px-3 ${padY}`} onClick={(e) => e.stopPropagation()}>
                        {canSelect(row) && (
                          <input
                            type="checkbox"
                            aria-label="Chọn dòng"
                            checked={selectedRow}
                            onChange={() => onToggleRow?.(id)}
                            className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500/30 cursor-pointer"
                          />
                        )}
                      </td>
                    )}
                    {columns.map((c) => (
                      <td
                        key={c.key}
                        className={`px-3 ${padY} align-middle ${alignClass(c.align)} ${hideClass(c.hideBelow)} ${c.align === 'right' ? 'tabular' : ''} ${c.sticky ? `sticky ${stickyLeft} z-10 dt-sticky-edge ${stickyBg(selectedRow)}` : ''} ${c.className || ''}`}
                      >
                        {c.render ? c.render(row) : row[c.key]}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
            {footer && <tfoot className="dt-foot sticky bottom-0 z-20 bg-surface-muted font-semibold text-ink">{footer}</tfoot>}
          </table>
        )}
        </div>
        {!state && edges.right && <div aria-hidden="true" className="dt-fade-right pointer-events-none absolute inset-y-0 right-0 w-10" />}
      </div>
      {pagination && !state && <Pagination {...pagination} />}
    </div>
  );
}

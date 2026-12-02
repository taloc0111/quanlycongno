import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import DataTable from './DataTable';

const columns = [
  { key: 'name', label: 'Khách hàng', sticky: true },
  ...Array.from({ length: 8 }, (_, i) => ({ key: `c${i}`, label: `Cột ${i}` })),
];
const rows = [{ id: 1, name: 'Gi That' }, { id: 2, name: 'Nguyen Le' }];

/** jsdom không tính layout → giả lập kích thước vùng cuộn. */
function fakeSize(el, { scrollWidth, clientWidth, scrollLeft = 0 }) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
  el.scrollLeft = scrollLeft;
}

describe('DataTable — cuộn ngang', () => {
  it('vùng bảng là region cuộn được, tiêu đề cột ghim trên cùng', () => {
    render(<DataTable columns={columns} rows={rows} />);
    const region = screen.getByRole('region', { name: /cuộn ngang/i });
    expect(region.className).toMatch(/overflow-auto/);
    expect(region.className).toMatch(/max-h-\[calc\(100dvh-8rem\)\]/);
    expect(region.querySelector('thead').className).toMatch(/sticky top-0/);
  });

  it('có cột chọn: cột ghim Khách hàng lệch sang phải ô checkbox, không đè lên nhau', () => {
    render(<DataTable columns={columns} rows={rows} selectable selectedIds={[]} onToggleRow={() => {}} onToggleAll={() => {}} />);
    const th = screen.getByRole('columnheader', { name: 'Khách hàng' });
    expect(th.className).toMatch(/sticky left-10/);
    expect(screen.getByLabelText('Chọn tất cả').closest('th').className).toMatch(/sticky left-0/);
    const cell = screen.getByText('Gi That').closest('td');
    expect(cell.className).toMatch(/sticky left-10/);
    expect(cell.className).not.toMatch(/bg-white|bg-inherit/);
  });

  it('không có cột chọn: cột ghim ở mép trái', () => {
    render(<DataTable columns={columns} rows={rows} />);
    expect(screen.getByRole('columnheader', { name: 'Khách hàng' }).className).toMatch(/sticky left-0/);
  });

  it('hiện vệt mờ mép phải khi còn cột; cuộn tới cuối thì ẩn; đã cuộn thì bật bóng cột ghim', () => {
    const { container } = render(<DataTable columns={columns} rows={rows} />);
    const region = screen.getByRole('region', { name: /cuộn ngang/i });

    fakeSize(region, { scrollWidth: 1600, clientWidth: 1000, scrollLeft: 0 });
    fireEvent.scroll(region);
    expect(container.querySelector('.dt-fade-right')).not.toBeNull();
    expect(region.hasAttribute('data-scrolled')).toBe(false);

    fakeSize(region, { scrollWidth: 1600, clientWidth: 1000, scrollLeft: 600 });
    fireEvent.scroll(region);
    expect(container.querySelector('.dt-fade-right')).toBeNull();
    expect(region.getAttribute('data-scrolled')).toBe('true');
  });

  it('thanh cuộn ngang nổi: hiện ở đáy màn hình khi đáy bảng khuất, ẩn khi thanh thật đã thấy; kéo nó là bảng cuộn theo', () => {
    render(<DataTable columns={columns} rows={rows} />);
    const region = screen.getByRole('region', { name: /cuộn ngang/i });
    fakeSize(region, { scrollWidth: 1600, clientWidth: 1000 });
    const vh = window.innerHeight;

    // Đáy bảng nằm dưới mép màn hình (vừa mở trang, bảng bắt đầu ở giữa) → thanh nổi hiện.
    region.getBoundingClientRect = () => ({ top: 300, bottom: vh + 400, left: 0, right: 1000, width: 1000, height: vh + 100 });
    fireEvent.scroll(window);
    const bar = screen.getByTestId('dt-hscroll');
    expect(bar.className).toMatch(/sticky bottom-0/);
    expect(bar.className).not.toMatch(/invisible/);
    expect(bar.firstElementChild.style.width).toBe('1600px');

    // Kéo thanh nổi → bảng cuộn ngang theo; cuộn bảng → thanh nổi theo.
    bar.scrollLeft = 250;
    fireEvent.scroll(bar);
    expect(region.scrollLeft).toBe(250);
    region.scrollLeft = 400;
    fireEvent.scroll(region);
    expect(bar.scrollLeft).toBe(400);

    // Kéo trang tới đáy bảng → thanh thật đã thấy → thanh nổi ẩn.
    region.getBoundingClientRect = () => ({ top: -200, bottom: vh - 50, left: 0, right: 1000, width: 1000, height: vh + 150 });
    fireEvent.scroll(window);
    expect(screen.getByTestId('dt-hscroll').className).toMatch(/invisible/);
  });

  it('bảng không tràn ngang: không có thanh nổi', () => {
    render(<DataTable columns={columns} rows={rows} />);
    const region = screen.getByRole('region', { name: /cuộn ngang/i });
    fakeSize(region, { scrollWidth: 900, clientWidth: 1000 });
    fireEvent.scroll(region);
    expect(screen.queryByTestId('dt-hscroll')).toBeNull();
  });

  it('đang tải / rỗng: không có vùng cuộn', () => {
    render(<DataTable columns={columns} rows={[]} emptyTitle="Chưa có vé" />);
    expect(screen.queryByRole('region')).toBeNull();
  });
});

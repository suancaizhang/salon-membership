import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Table, type TableProps } from 'antd';

export type FormProtection = { dirty: boolean; pending: boolean };
export const NavigationContext = createContext<{
  register: (key: symbol, state: FormProtection | null) => void;
  run: (action: () => void) => void;
} | null>(null);

export function useFormProtection(dirty: boolean, pending = false) {
  const context = useContext(NavigationContext);
  const key = useRef(Symbol('form'));
  useEffect(() => {
    context?.register(key.current, { dirty, pending });
    return () => context?.register(key.current, null);
  }, [context, dirty, pending]);
}

export function useGuardedAction() {
  const context = useContext(NavigationContext);
  return (action: () => void) => context ? context.run(action) : action();
}

export function useDetailFocus() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      ref.current?.focus({ preventScroll: true });
      ref.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return ref;
}

export function useValidationFocus(ref: RefObject<HTMLElement>, error: string) {
  useEffect(() => {
    if (!error) return;
    const frame = requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [ref, error]);
}

export function ResponsiveRecords<T extends object>({ renderCard, ...props }: TableProps<T> & { renderCard: (item: T) => ReactNode }) {
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 900px)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 900px)');
    const update = () => setCompact(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return compact ? <div className="record-cards">{props.dataSource?.map((item, index) =>
    <article className="record-card" key={typeof props.rowKey === 'function' ? props.rowKey(item, index) : String(item[props.rowKey as keyof T])}>{renderCard(item)}</article>,
  )}</div> : <Table<T> {...props} pagination={props.pagination ?? { pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }} scroll={{ x: 760, ...props.scroll }}/>;
}

export function Identifier({ value, label = '完整编号' }: { value: string; label?: string }) {
  return <details className="identifier"><summary>{label}</summary><code>{value}</code></details>;
}

import { BottomTabBar, type BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useCallback, useSyncExternalStore, type PropsWithChildren } from 'react';
import { createPortal } from 'react-dom';
import type { MainTab } from './TabMasthead';
import './tab-masthead.css';

// Keep each screen's existing actions and callbacks as it moves between layouts.
const slots = new Map<string, HTMLDivElement>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function ActionSlot({ name, active }: { name: string; active: boolean }) {
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (node) slots.set(name, node);
    else slots.delete(name);
    listeners.forEach(listener => listener());
  }, [name]);
  return <div hidden={!active} ref={attach} className="clu-tab-actions" />;
}

export function TabHeaderSlot({ tab, children }: PropsWithChildren<{ tab: MainTab }>) {
  const target = useSyncExternalStore(subscribe, () => slots.get(tab), () => undefined);
  return target ? createPortal(children, target) : <>{children}</>;
}

export function DesktopTabBar(props: BottomTabBarProps) {
  return <header className="clu-tab-masthead"><div className="clu-tab-row">
    <span className="clu-tab-brand">Clu</span>
    <nav aria-label="Main navigation"><BottomTabBar {...props} /></nav>
    {props.state.routes.map((route, i) => <ActionSlot key={route.key} name={route.name} active={i === props.state.index} />)}
  </div></header>;
}

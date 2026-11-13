// Test-only DOM Adapter for the external Taro UI runtime. Business HTTP is real.
import type { ReactNode } from 'react';
export function View({ children, className, role }: { children?: ReactNode; className?: string; role?: string }) { return <div className={className} role={role}>{children}</div>; }
export function Text({ children, className }: { children?: ReactNode; className?: string; selectable?: boolean }) { return <span className={className}>{children}</span>; }
export function Button({ children, className, disabled, onClick }: { children?: ReactNode; className?: string; disabled?: boolean; loading?: boolean; onClick?: () => void }) { return <button className={className} disabled={disabled} onClick={onClick}>{children}</button>; }
export function Input({ className, value, placeholder, maxlength, disabled, onInput }: { className?: string; value: string; placeholder?: string; maxlength?: number; disabled?: boolean; onInput: (event: {detail:{value:string}}) => void }) { return <input className={className} value={value} placeholder={placeholder} maxLength={maxlength} disabled={disabled} onChange={e=>onInput({detail:{value:e.target.value}})}/>; }
export function Canvas({ id, style }: { id: string; canvasId?: string; style?: React.CSSProperties }) { return <canvas id={id} width={240} height={240} style={style}/>; }

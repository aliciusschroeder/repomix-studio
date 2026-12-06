import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact';
import { Icon } from './Icon';
import { type TipContent, useTip } from './Tooltip';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon' | 'ref' | 'class'> {
  class?: string;
  variant?: 'primary' | 'secondary';
  icon?: string;
  children?: ComponentChildren;
  buttonRef?: Ref<HTMLButtonElement>;
}

export function Button({ variant = 'secondary', icon, children, class: cls, buttonRef, ...rest }: ButtonProps) {
  return (
    <button type="button" ref={buttonRef} class={`rs-button rs-button-${variant}${cls ? ` ${cls}` : ''}`} {...rest}>
      {icon && <Icon name={icon} />}
      {children !== undefined && <span class="rs-button-label">{children}</span>}
    </button>
  );
}

export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'icon' | 'label' | 'ref' | 'class'
> {
  class?: string;
  icon: string;
  /** Accessible name, also the tooltip unless `tip` is given. */
  label: string;
  tip?: TipContent;
  active?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}

export function IconButton({ icon, label, tip, active, class: cls, buttonRef, ...rest }: IconButtonProps) {
  const tipProps = useTip(tip ?? label);
  return (
    <button
      type="button"
      ref={buttonRef}
      aria-label={label}
      class={`rs-iconbutton${active ? ' is-active' : ''}${cls ? ` ${cls}` : ''}`}
      {...tipProps}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}

export interface LinkButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'ref' | 'class'> {
  class?: string;
  children: ComponentChildren;
}

/** An action that reads like a link: inline text actions such as Open, Copy, Measure. */
export function LinkButton({ children, class: cls, ...rest }: LinkButtonProps) {
  return (
    <button type="button" class={`rs-link${cls ? ` ${cls}` : ''}`} {...rest}>
      {children}
    </button>
  );
}

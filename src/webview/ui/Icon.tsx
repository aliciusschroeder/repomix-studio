export interface IconProps {
  /** Codicon name without the `codicon-` prefix. */
  name: string;
  class?: string;
  /** Rotating icon for progress; stops under reduced motion (see base.css). */
  spin?: boolean;
}

export function Icon({ name, class: cls, spin }: IconProps) {
  const classes = `codicon codicon-${name}${spin ? ' codicon-modifier-spin' : ''}${cls ? ` ${cls}` : ''}`;
  return <i class={classes} aria-hidden="true" />;
}

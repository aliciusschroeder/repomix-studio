import { RuleLists } from './RuleLists';
import { Sources } from './Sources';

/** Rules column of the Scope Editor: the three rule lists, then the ignore sources. */
export function RulesColumn() {
  return (
    <section class="rs-rules-col" aria-label="Rules">
      <RuleLists />
      <Sources />
    </section>
  );
}

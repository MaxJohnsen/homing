import { useState } from 'react';
import { cn } from 'cn';
import { focusRing } from '@/components/screen';
import { Checkbox } from '@/components/ui/checkbox';
import { inOrder, type SpaceSummary } from '@/lib/spaces';

/** With more spaces than this, a filter by name helps find one, as the sidebar's does. */
const many = 12;

/**
 * Your spaces as a list to tick, in the sidebar's order, each with where it sits, such as "In Acme",
 * and your personal space saying only you are there. Archived ones are left out, and so are any the
 * caller leaves out, such as where something is used already. Past twelve, a field finds one by name.
 */
export function SpacePicker({ spaces, leaveOut = [], chosen, onChange, label, on = 'card' }: {
  spaces: SpaceSummary[];
  leaveOut?: string[];
  chosen: string[];
  onChange: (chosen: string[]) => void;
  /** What the list is for, for screen readers. */
  label: string;
  /** The surface the list sits on, which a row steps away from when hovered. */
  on?: 'card' | 'muted';
}) {
  const [typed, setTyped] = useState('');
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const offered = treeOrder(spaces).filter((space) => !space.archived && !leaveOut.includes(space.id));
  const query = offered.length > many ? typed.trim().toLowerCase() : '';
  const shown = query ? offered.filter((space) => nameOf(space).toLowerCase().includes(query)) : offered;
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="sr-only">{label}</legend>
      {offered.length > many && (
        <input
          type="search"
          aria-label="Find a space"
          placeholder={`Find one of ${offered.length} spaces`}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className={cn('mb-1 h-10 w-full rounded-full px-4 text-base outline-none placeholder:text-muted-foreground', on === 'card' ? 'bg-muted' : 'bg-card', focusRing)}
        />
      )}
      <ul className="flex flex-col">
        {shown.map((space) => {
          const above = space.parentId ? byId.get(space.parentId) : undefined;
          return (
            <li key={space.id}>
              <label className={cn('-mx-2 flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5', on === 'card' ? 'hover:bg-muted' : 'hover:bg-card/60')}>
                <Checkbox
                  checked={chosen.includes(space.id)}
                  onCheckedChange={(checked) => onChange(checked ? [...chosen, space.id] : chosen.filter((id) => id !== space.id))}
                />
                <span className="flex min-w-0 flex-col">
                  <span className={cn('text-base [overflow-wrap:anywhere]', chosen.includes(space.id) && 'font-semibold')}>{nameOf(space)}</span>
                  {above ? (
                    <span className="text-sm text-muted-foreground">In {above.personal ? 'your personal space' : above.name}</span>
                  ) : space.personal && <span className="text-sm text-muted-foreground">Only you are there</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {query && shown.length === 0 && <p className="text-sm text-muted-foreground">No space is called that.</p>}
    </fieldset>
  );
}

const nameOf = (space: SpaceSummary) => (space.personal ? 'Your personal space' : space.name);

/** The spaces as the sidebar has them: your personal space first, each followed by the spaces in it. */
function treeOrder(spaces: SpaceSummary[]): SpaceSummary[] {
  const ids = new Set(spaces.map((space) => space.id));
  const walk = (space: SpaceSummary): SpaceSummary[] => [space, ...spaces.filter((one) => one.parentId === space.id).flatMap(walk)];
  return inOrder(spaces.filter((space) => space.parentId === null || !ids.has(space.parentId))).flatMap(walk);
}

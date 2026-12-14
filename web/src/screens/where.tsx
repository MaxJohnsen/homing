import { useState } from 'react';
import { cn } from 'cn';
import { wrapsLabel } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { SpacePicker } from '@/components/space-picker';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { listed, markedAs, nameOf, serviceOf, spaceNamed, type ConnectionPageData } from '@/lib/connections';
import type { SpaceSummary } from '@/lib/spaces';
import { Actions, Decision, OnlyForMe } from '@/screens/add-connection';

/** What choosing where comes to: used in the spaces chosen, under the name given, or kept unused, or why not, and about which field. */
export type Place = (spaces: string[], name?: string) => Promise<{ field?: string; message: string } | undefined>;

/**
 * Back from the service, the second decision: "Linear is connected. Where should your assistant use
 * it?" Your spaces follow to tick, in the sidebar's order, and "Only for me" names those ticked. A
 * service has your name for it under them, starting as the service's own. Using it there, or in no
 * space yet, opens the connection's page. Someone with only their personal space finds it ticked.
 */
export function Where({ data, spaces, place }: { data: ConnectionPageData; spaces: SpaceSummary[]; place?: Place }) {
  const offered = spaces.filter((space) => !space.archived && !data.spaces.some((used) => used.id === space.id));
  const [chosen, setChosen] = useState<string[]>(() => (offered.length === 1 && offered[0].personal ? [offered[0].id] : []));
  const [name, setName] = useState(data.name ?? '');
  const [busy, setBusy] = useState<'use' | 'none'>();
  const [problem, setProblem] = useState<{ field?: string; message: string }>();
  const service = data.provider === 'service';
  const named = service && data.entry ? data.entry.name : service ? nameOf(data) : serviceOf(data);
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const ticked = chosen.map((id) => byId.get(id)).filter((space) => space !== undefined);
  const names = ticked.map(spaceNamed);
  const shared = ticked.filter((space) => !space.private).map(spaceNamed);
  const go = async (how: 'use' | 'none') => {
    if (!place) return;
    setBusy(how);
    setProblem(undefined);
    const answer = await place(how === 'use' ? chosen : [], service && name.trim() !== (data.name ?? '') ? name.trim() : undefined);
    // On its way to the connection's page, it stays busy until it's there.
    if (!answer) return;
    setBusy(undefined);
    setProblem(answer);
  };

  return (
    <Decision mark={<ServiceMark provider={data.provider} mark={data.entry?.mark} name={markedAs(data)} size="lg" />}>
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{named} is connected. Where should your assistant use it?</h1>
        <p className="text-base text-pretty">It reaches {named} when it works in the spaces you choose. You can change this at any time.</p>
      </div>
      {offered.length > 0 && (
        <div className="rounded-xl bg-muted px-4 py-2">
          <SpacePicker spaces={spaces} leaveOut={data.spaces.map((space) => space.id)} chosen={chosen} onChange={setChosen} label="Spaces to use it in" on="muted" />
        </div>
      )}
      <OnlyForMe spaces={shared.length ? listed(shared) : undefined} />
      {service && (
        <Field data-invalid={problem?.field === 'name' || undefined}>
          <FieldLabel htmlFor="connection-name">Your name for it</FieldLabel>
          <Input id="connection-name" autoComplete="off" className="h-11" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} aria-invalid={problem?.field === 'name' || undefined} disabled={busy !== undefined} />
          <FieldDescription>{data.entry ? `It tells this one apart if you connect another ${data.entry.name}.` : 'It’s what this service goes by in Homing.'}</FieldDescription>
          {problem?.field === 'name' && <FieldError>{problem.message}</FieldError>}
        </Field>
      )}
      <Actions
        cancel={<Button variant="outline" size="lg" className="h-11 text-base sm:px-5" disabled={busy !== undefined || !place} onClick={() => go('none')}>Not in any space yet</Button>}
        main={
          <Button size="lg" className={cn(wrapsLabel, 'min-h-11 text-base sm:px-5')} disabled={busy !== undefined || chosen.length === 0 || !place} onClick={() => go('use')}>
            {names.length ? `Use it in ${listed(names)}` : 'Choose the spaces'}
          </Button>
        }
      />
      {problem && problem.field !== 'name' && <FieldError>{problem.message}</FieldError>}
    </Decision>
  );
}

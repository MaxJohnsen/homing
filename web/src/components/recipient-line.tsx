import { cn } from 'cn';
import type { Recipient } from '@/lib/proposals';

/** Someone an email or an invitation goes to: their full address, with their name when it says more, each isolated, and a label when they're outside. */
export function RecipientLine({ person, label }: { person: Recipient; label: string }) {
  const named = person.name && person.name !== person.address;
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-base break-words">
      {named && <bdi>{person.name}</bdi>}
      <span className={cn(named && 'text-muted-foreground')}>{named ? <>&lt;<bdi>{person.address}</bdi>&gt;</> : <bdi>{person.address}</bdi>}</span>
      {person.outside && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold whitespace-nowrap">{label}</span>}
    </li>
  );
}

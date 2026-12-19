import { Hash } from 'lucide-react';
import { cn } from 'cn';
import { GitHubLogo, GoogleLogo, MicrosoftLogo } from '@/components/provider-logos';
import { marks } from '@/lib/marks';

/**
 * A service's mark on a small tile of the page's tone: its own, in its own color, from Simple Icons
 * or as Homing ships Microsoft's, GitHub's and Google's, or its name's initial where Homing has no
 * mark for it. Slack keeps a plain sign of a channel until its own is added. A mark only names its service, so
 * it's hidden from screen readers, which read the name beside it.
 */
export function ServiceMark({ provider, mark, name, size = 'md', on = 'card', className }: {
  /** The connector, such as microsoft, whose mark Homing ships. */
  provider?: string;
  /** Simple Icons' name for the mark, as the catalog has it. */
  mark?: string | null;
  /** The service's name, whose initial stands in for a mark. */
  name: string;
  size?: 'md' | 'lg';
  /** The surface the tile sits on, which it steps away from. */
  on?: 'card' | 'page';
  className?: string;
}) {
  const icon = mark ? marks[mark] : undefined;
  const shown =
    provider === 'microsoft' || mark === 'microsoft' ? <MicrosoftLogo />
    : provider === 'github' || mark === 'github' ? <GitHubLogo />
    : provider === 'google' || mark === 'google' ? <GoogleLogo />
    : provider === 'slack' ? <Hash className="text-muted-foreground" />
    : icon ? <svg viewBox="0 0 24 24"><path fill={icon.color} d={icon.path} /></svg>
    : <span className="font-semibold text-foreground">{initialOf(name)}</span>;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center',
        size === 'lg' ? 'size-12 rounded-[14px] text-base [&>svg]:size-6' : 'size-9 rounded-[10px] text-sm [&>svg]:size-[18px]',
        on === 'card' ? 'bg-background' : 'bg-card',
        className,
      )}
    >
      {shown}
    </span>
  );
}

/** The first letter or digit of a name, such as T for Tripletex or A for Acme’s Linear. */
function initialOf(name: string): string {
  return name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? '?';
}

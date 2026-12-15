import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Shell } from '@/components/app-shell';
import { failed, LoadFailed, ScreenHeader } from '@/components/screen';
import { api, ApiError } from '@/lib/api';
import { recallConnecting, recallConnectingAt, startConnecting, type CatalogData, type ListedYours } from '@/lib/catalog';
import { connectionNotices, nameOf, signInAgain, spaceNamed, type ConnectionPageData, type ConversationsToChoose, type ListedData, type NoSignature, type PlaceToChooseData, type ServiceToolsData, type SpaceConnectionsData, type SuggestedSignature, type YourConnectionsData, type YoursData } from '@/lib/connections';
import type { IncludableData, IncludeSummary, WaitingSkill, RuleActions, RuleData, SkillData, SkillSummary } from '@/lib/guidance';
import type { ChangeData, NewPage, OverviewData, PageActions, PageData, PageOrder, PagesData, SourceData, SourcesData, WriteOverview } from '@/lib/knowledge';
import { reload, useLoad } from '@/lib/load';
import type { PublicationData, RequestData, WaitingData } from '@/lib/proposals';
import { useRecent } from '@/lib/recent';
import { navigate, routeOf, useAddress, type Route, type SpaceView } from '@/lib/router';
import { sourceName } from '@/lib/knowledge';
import type { SearchData, SearchKind } from '@/lib/search';
import type { DeletionData, SpaceData, SpaceSummary } from '@/lib/spaces';
import { AccountPage } from '@/pages/account';
import { ProposalPage } from '@/pages/proposal';
import type { AccountData } from '@/screens/account';
import { Admin, type AdminData, type InviteMade } from '@/screens/admin';
import { Home } from '@/screens/home';
import { Rules, Skills } from '@/screens/guidance';
import { Page } from '@/screens/page';
import { Pages, type PageFilters } from '@/screens/pages';
import { Changes } from '@/screens/changes';
import { Overview } from '@/screens/overview';
import { Search } from '@/screens/search';
import { Source, Sources, type DocumentActions } from '@/screens/sources';
import { Skill } from '@/screens/skill';
import { ImportSpace, type ImportPreviewData } from '@/screens/import-space';
import { NewSpace } from '@/screens/new-space';
import { archivedItself, Members, Space, SpaceSettings, type ConversionData, type MemberActions, type ShareSpaceActions } from '@/screens/space';
import { Connection, type ConnectionPageActions } from '@/screens/connection';
import type { PartActions } from '@/screens/connection-parts';
import { AddConnection, ConnectByAddress } from '@/screens/add-connection';
import { Catalog, type StartedIn } from '@/screens/catalog';
import { Connections } from '@/screens/connections';
import { Where } from '@/screens/where';
import { YourConnections } from '@/screens/your-connections';
import { Tasks, type TaskActions, type TasksData } from '@/screens/tasks';
import { Waiting } from '@/screens/waiting';

/** The signed-in app: the shelf with your spaces, and the screen you're on beside it. */
export function AppPage() {
  const address = useAddress();
  const route = routeOf(location.pathname) ?? { name: 'home' };
  const meLoad = useLoad<AccountData>('/api/me');
  const spacesLoad = useLoad<{ spaces: SpaceSummary[] }>('/api/spaces');
  const me = meLoad.data;
  const spaces = spacesLoad.data?.spaces;
  const waitingLoad = useLoad<{ waiting: WaitingData[]; connections: YoursData[] }>('/api/waiting').data;
  const waiting = waitingLoad?.waiting;
  // Your connections that need you, such as to sign in again, which the sidebar counts and Home lists.
  const needing = waitingLoad?.connections;

  const skill = useLoad<SkillData>(route.name === 'skill' ? `/api/skills/${route.id}` : '').data;
  const page = useLoad<PageData>(route.name === 'page' ? `/api/pages/${route.id}` : '').data;
  const source = useLoad<SourceData>(route.name === 'source' ? `/api/sources/${route.id}` : '').data;
  // The space the screen is in, so the shelf shows where you are.
  const spaceId = route.name === 'space' ? route.id
    : route.name === 'skill' ? (skill?.spaceId ?? undefined)
      : route.name === 'page' ? page?.space.id
        : route.name === 'source' ? source?.space.id : undefined;
  const { recent, opened } = useRecent(me?.email ?? '');
  // Only a space that opened counts as visited.
  const visited = route.name === 'space' && spaces?.some((space) => space.id === route.id) ? route.id : undefined;
  useEffect(() => {
    if (me && visited) opened(visited);
  }, [me, visited, opened]);
  // The time zone you're in, so your assistant's search by days takes your days. Homing keeps it only when it changed.
  const signedIn = Boolean(me);
  useEffect(() => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (signedIn && timeZone) api('/api/me/time-zone', { timeZone }).catch(() => {});
  }, [signedIn]);

  if (!me || !spaces) {
    return failed(meLoad.error, spacesLoad.error) ? (
      <main className="mx-auto max-w-xl px-4 py-16"><LoadFailed paths={['/api/me', '/api/spaces']} /></main>
    ) : null;
  }
  return (
    <Shell
      person={me}
      spaces={spaces}
      waiting={waiting?.length ?? 0}
      needs={needing?.length ?? 0}
      recent={recent}
      route={route}
      spaceId={spaceId}
      onSignOut={async () => {
        await api('/api/auth/sign-out', {});
        location.assign('/sign-in');
      }}
    >
      {/* A new screen for each address; searching and filtering within one keeps it. */}
      <Screen key={route.name === 'new space' ? address : address.split('?')[0]} route={route} me={me} spaces={spaces} waiting={waiting} needing={needing} recent={recent.map((id) => spaces.find((space) => space.id === id)).filter((space) => space !== undefined)} />
    </Shell>
  );
}

function Screen({ route, me, spaces, waiting, needing, recent }: { route: Route; me: AccountData; spaces: SpaceSummary[]; waiting?: WaitingData[]; needing?: YoursData[]; recent: SpaceSummary[] }) {
  switch (route.name) {
    case 'home':
      return <Titled title="Home"><HomePage me={me} waiting={waiting} needing={needing} recent={recent} /></Titled>;
    case 'connections':
      return <Titled title="Connections"><ConnectionsPage /></Titled>;
    case 'connection':
      return <ConnectionPage id={route.id} spaces={spaces} />;
    case 'catalog':
      return <Titled title="Add a connection"><CatalogPage spaces={spaces} /></Titled>;
    case 'add connection':
      return <AddConnectionPage id={route.id} spaces={spaces} you={me.name} />;
    case 'where':
      return <WherePage id={route.id} spaces={spaces} />;
    case 'search':
      return <Titled title="Search"><SearchPage /></Titled>;
    case 'changes':
      return <Titled title="What changed"><ChangesPage /></Titled>;
    case 'waiting':
      return <Titled title="Waiting for you">{waiting && <Waiting waiting={waiting} />}</Titled>;
    case 'account':
      return <Titled title="Your account"><AccountPage /></Titled>;
    case 'admin':
      return <Titled title="Looking after Homing"><AdminPage /></Titled>;
    case 'proposal':
      return <Titled title="A decision"><ProposalPage id={route.id} /></Titled>;
    case 'new space':
      return <Titled title="New space"><NewSpacePage spaces={spaces} /></Titled>;
    case 'import space':
      return <Titled title="Import a space"><ImportSpacePage /></Titled>;
    case 'space':
      return <SpacePage id={route.id} view={route.view ?? 'overview'} />;
    case 'page':
      return <PagePage id={route.id} />;
    case 'source':
      return <SourcePage id={route.id} />;
    case 'skill':
      return <SkillPage id={route.id} />;
  }
}

type ChangesAnswer = { changes: ChangeData[]; more: boolean; archived: boolean };

/**
 * The changes at an address, and whether archived ones are in them. While the next answer is on
 * its way, the last one stays, as it was, so the list swaps in place.
 */
function useChanges(path: string, withArchived: boolean) {
  const { data, error } = useLoad<ChangesAnswer>(path);
  const last = useRef<{ data: ChangesAnswer; withArchived: boolean }>(undefined);
  if (data) last.current = { data, withArchived };
  return { shown: last.current, updating: !data, error };
}

function HomePage({ me, waiting, needing, recent }: { me: AccountData; waiting?: WaitingData[]; needing?: YoursData[]; recent: SpaceSummary[] }) {
  const { data, error } = useLoad<{ requests: RequestData[] }>('/api/requests');
  // What changed in archived spaces and pages shows only when asked for, which the address keeps.
  const withArchived = new URLSearchParams(location.search).get('archived') === '1';
  const path = `/api/changes?limit=5${withArchived ? '&archived=1' : ''}`;
  const changes = useChanges(path, withArchived);
  const requests = data?.requests;
  if (failed(error, changes.error)) return <LoadFailed paths={['/api/requests', '/api/waiting', path]} />;
  if (!waiting || !requests || !changes.shown) return null;
  const { data: shown } = changes.shown;
  return (
    <Home
      data={{
        name: me.name, waiting, assistants: me.assistants.length, mcpUrl: me.mcpUrl, requests,
        changes: shown.changes, moreChanges: shown.more, archivedChanges: shown.archived, withArchived: changes.shown.withArchived, connections: needing,
      }}
      recent={recent}
      signInAgain={signInAgain}
      onArchived={(include) => navigate(include ? '/?archived=1' : '/')}
      updating={changes.updating}
    />
  );
}

/** Importing a space from an export, then opening it. */
function ImportSpacePage() {
  const failed = (body: { message?: string; field?: string }) => ({ problem: body.message ?? 'Something went wrong. Try again.', field: body.field });
  const unreachable = { problem: 'Homing can’t be reached right now. Check your connection and try again.' };
  return (
    <ImportSpace
      actions={{
        // The zip goes as it is, onto Homing's disk, saying how much of it is sent as it goes.
        preview: (file, sent) => new Promise((resolve) => {
          const request = new XMLHttpRequest();
          request.open('POST', '/api/import/preview');
          request.setRequestHeader('content-type', 'application/zip');
          request.upload.onprogress = (event) => event.lengthComputable && sent(event.loaded / event.total);
          request.upload.onload = () => sent(1);
          request.onload = () => {
            let body: Record<string, unknown> = {};
            try {
              body = JSON.parse(request.responseText);
            } catch {}
            resolve(request.status === 200 ? { preview: body as unknown as ImportPreviewData } : failed(body));
          };
          request.onerror = () => resolve(unreachable);
          request.send(file);
        }),
        import: async (name, hash) => {
          try {
            const response = await fetch(`/api/import?${new URLSearchParams({ name, hash })}`, { method: 'POST' });
            const body = await response.json().catch(() => ({}));
            return response.ok ? { started: true as const } : failed(body);
          } catch {
            return unreachable;
          }
        },
        // Fails when Homing can't be reached, so a moment without it isn't taken for the import stopping.
        progress: async () => {
          const response = await fetch('/api/import');
          if (!response.ok) throw new Error(`Homing answered ${response.status}.`);
          return response.json();
        },
        reading: async () => {
          const response = await fetch('/api/import/preview');
          if (!response.ok) throw new Error(`Homing answered ${response.status}.`);
          return response.json();
        },
      }}
      onImported={async (id) => {
        await reload('/api/spaces');
        navigate(`/spaces/${id}`);
      }}
      onCancel={() => (history.length > 1 ? history.back() : navigate('/'))}
    />
  );
}

/** Starting a space, from the sidebar or from the space it goes in, then opening it. */
function NewSpacePage({ spaces }: { spaces: SpaceSummary[] }) {
  const search = new URLSearchParams(location.search);
  return (
    <NewSpace
      spaces={spaces}
      start={search.get('in') ?? undefined}
      name={search.get('name')?.slice(0, 100) ?? undefined}
      create={async (input) => {
        try {
          return await api<{ id: string }>('/api/spaces', input);
        } catch (error) {
          return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.', field: error instanceof ApiError ? error.field : undefined };
        }
      }}
      onCreated={async (id) => {
        await reload('/api/spaces');
        navigate(`/spaces/${id}`);
      }}
      onCancel={() => (history.length > 1 ? history.back() : navigate('/'))}
    />
  );
}

/** Sharing a space from your personal tree, then showing it, and the sidebar, as they are now. */
function shareSpace(spaceId: string): ShareSpaceActions {
  return {
    conversion: async () => {
      try {
        return await api<ConversionData>(`/api/spaces/${spaceId}/conversion`);
      } catch {
        return undefined;
      }
    },
    convert: async (input) => {
      try {
        await api(`/api/spaces/${spaceId}/conversion`, input);
        await Promise.all([reload(`/api/spaces/${spaceId}`), reload('/api/spaces')]);
      } catch (error) {
        return error instanceof Error ? error.message : 'Something went wrong. Try again.';
      }
    },
  };
}

/** Changing tasks directly, then showing them as they are now. */
function taskActions(spaceId: string): TaskActions {
  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await reload(`/api/spaces/${spaceId}/tasks`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) await reload(`/api/spaces/${spaceId}/tasks`);
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
  return {
    add: (input) => run(() => api(`/api/spaces/${spaceId}/tasks`, input)),
    done: (taskId, done) => run(() => api(`/api/tasks/${taskId}`, { done })),
    share: (taskId) => run(() => api(`/api/tasks/${taskId}/share`, {})),
  };
}

/** Changing who is in a space directly, then showing its members as they are now. */
function memberActions(spaceId: string): MemberActions {
  const fresh = () => Promise.all([reload(`/api/spaces/${spaceId}`), reload('/api/spaces')]);
  return {
    add: async (email, admin) => {
      try {
        const added = await api<{ name: string }>(`/api/spaces/${spaceId}/members`, { email, admin });
        await fresh();
        return { name: added.name };
      } catch (error) {
        return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.', field: error instanceof ApiError ? error.field : undefined };
      }
    },
    change: async (personId, change) => {
      try {
        await api(`/api/spaces/${spaceId}/members/${personId}`, { change });
        // Leaving a space can take it, and the spaces in it, out of your sidebar.
        await fresh();
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) await fresh();
        return error instanceof Error ? error.message : 'Something went wrong. Try again.';
      }
    },
  };
}

/** The space you started adding a connection in, as the address names it, if it's one of yours. */
function startedIn(spaces: SpaceSummary[]): StartedIn | undefined {
  const id = new URLSearchParams(location.search).get('space')?.toLowerCase();
  const space = spaces.find((one) => one.id === id);
  return space && { id: space.id, name: space.name, personal: space.personal, private: space.private };
}

/** Uses one of your connections in the space you started in, without signing in again, then shows its Connections there. */
function usingIn(space: StartedIn | undefined) {
  return async (connection: ListedYours) => {
    if (!space) return 'Choose the space first.';
    try {
      await api(`/api/connections/${connection.id}/spaces`, { spaces: [space.id] });
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
    await Promise.all([reload('/api/connections'), reload(`/api/spaces/${space.id}/connections`)]);
    navigate(`/spaces/${space.id}/connections?${new URLSearchParams({ connection: 'used', name: nameOf(connection) })}`);
  };
}

/** Homing's list of services to connect, in a space if you started in one. */
function CatalogPage({ spaces }: { spaces: SpaceSummary[] }) {
  const space = startedIn(spaces);
  const path = `/api/catalog${space ? `?space=${space.id}` : ''}`;
  const { data, error } = useLoad<CatalogData>(path);
  if (failed(error)) return <LoadFailed paths={[path]} />;
  if (!data) return null;
  return <Catalog data={data} space={space} use={usingIn(space)} />;
}

/**
 * Connecting one service in Homing's list, or any other by its address, in a space if you started in
 * one, and back from the service's page with nothing connected, why, said once, with an app you set
 * up, naming its workspace where known. Forgetting an app you set up, offering it to a space or no
 * longer, reads the list again.
 */
function AddConnectionPage({ id, spaces, you }: { id: string; spaces: SpaceSummary[]; you: string }) {
  const space = startedIn(spaces);
  const path = `/api/catalog${space ? `?space=${space.id}` : ''}`;
  const { data, error } = useLoad<CatalogData>(id === 'address' ? '' : path);
  const [notice] = useState(() => connectionNotices.find((name) => name === new URLSearchParams(location.search).get('connection')));
  const [at] = useState(() => (notice ? recallConnectingAt() : undefined));
  const changed = async (asked: Promise<unknown>) => {
    try {
      await asked;
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
    await reload(path);
    return undefined;
  };
  const forget = (registration: string) => changed(api(`/api/registrations/${registration}/forget`, {}));
  const offer = (registration: string, space: string | null) => changed(api(`/api/registrations/${registration}/offer`, { space }));
  useEffect(() => {
    if (!notice) return;
    const address = new URL(location.href);
    address.searchParams.delete('connection');
    history.replaceState(null, '', address);
  }, [notice]);
  const inSpace = space && { space: space.id };
  if (id === 'address') {
    return (
      <Titled title="Connect a service by its address">
        <ConnectByAddress
          space={space}
          start={(body) => startConnecting({ ...body, ...inSpace }, typeof body.name === 'string' ? body.name : 'It')}
          use={usingIn(space)}
          onListed={(entry) => navigate(`/connections/add/${entry}${space ? `?space=${space.id}` : ''}`, { replace: true })}
        />
      </Titled>
    );
  }
  const entry = data?.entries.find((one) => one.id === id);
  return (
    <Titled title={entry ? `Connect ${entry.name}` : 'Add a connection'}>
      {failed(error) && <LoadFailed paths={[path]} />}
      {data && !entry && <ScreenHeader title="There’s no service here" meta="It isn’t one this Homing connects. The services it does are under Add a connection." />}
      {entry && <AddConnection entry={entry} space={space} notice={notice} at={at} start={(body, workspace) => startConnecting({ ...body, ...inSpace }, entry.name, workspace)} forget={forget} offer={offer} you={you} spaces={spaces} />}
    </Titled>
  );
}

/** Back from the service, where your assistant uses the connection: the spaces chosen, your name for a service, then its page. */
function WherePage({ id, spaces }: { id: string; spaces: SpaceSummary[] }) {
  const path = `/api/connections/${id}`;
  const { data, error } = useLoad<ConnectionPageData>(path);
  // One whose places you choose, such as GitHub's repositories, chooses them on its page instead.
  useEffect(() => {
    if (data?.chosen.length) navigate(`/connections/${id}`, { replace: true });
  }, [data, id]);
  return (
    <Titled title={data ? `Where to use ${nameOf(data)}` : 'Connection'}>
      {error?.status === 404 && <ScreenHeader title="There’s no connection of yours here" meta="It may have been disconnected. Your connections are under Connections." />}
      {failed(error) && <LoadFailed paths={[path]} />}
      {data && !error && !data.chosen.length && (
        <Where
          data={data}
          spaces={spaces}
          place={async (chosen, name) => {
            try {
              if (name !== undefined) await api(`${path}/name`, { name });
              if (chosen.length) await api(`${path}/spaces`, { spaces: chosen });
            } catch (error) {
              return { field: error instanceof ApiError ? error.field : undefined, message: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
            }
            await Promise.all([reload(path), reload('/api/connections')]);
            navigate(`/connections/${id}?connection=${chosen.length ? 'used' : 'unused'}`, { replace: true });
          }}
        />
      )}
    </Titled>
  );
}

/** Your connections, and what happened on a system's page, said once, such as a sign-in that expired. */
function ConnectionsPage() {
  const { data, error } = useLoad<YourConnectionsData>('/api/connections');
  const listing = useLoad<ListedData>('/api/catalog');
  const [notice] = useState(() => connectionNotices.find((name) => name === new URLSearchParams(location.search).get('connection')));
  useEffect(() => {
    if (notice) history.replaceState(null, '', location.pathname);
  }, [notice]);
  if (failed(error)) return <LoadFailed paths={['/api/connections']} />;
  // Homing's list names the kinds and where to start; without it, they show all the same.
  if (!data || (!listing.data && !listing.error)) return null;
  return <YourConnections data={data} listing={listing.data} notice={notice} signInAgain={signInAgain} />;
}

/**
 * One of your connections, opened at a part, such as its calendar, and back from its system's page,
 * with what happened there and the space to choose places for, said and opened once.
 */
function ConnectionPage({ id, spaces }: { id: string; spaces: SpaceSummary[] }) {
  const path = `/api/connections/${id}`;
  const { data, error } = useLoad<ConnectionPageData>(path);
  // The same actions for as long as the page shows, so a part that asks its service when it shows, such as the tools, asks once.
  const actions = useMemo(() => connectionPageActions(id), [id]);
  const [landing] = useState(() => {
    const search = new URLSearchParams(location.search);
    return { notice: connectionNotices.find((name) => name === search.get('connection')), choose: search.get('choose') ?? undefined, part: search.get('part') ?? undefined };
  });
  useEffect(() => {
    if (!landing.notice && !landing.choose) return;
    const address = new URL(location.href);
    address.searchParams.delete('connection');
    address.searchParams.delete('choose');
    history.replaceState(null, '', address);
  }, [landing]);
  return (
    <Titled title={data ? nameOf(data) : 'Connection'}>
      {error?.status === 404 && <ScreenHeader title="There’s no connection of yours here" meta="It may have been disconnected. Your connections are under Connections." />}
      {failed(error) && <LoadFailed paths={[path]} />}
      {data && !error && <Connection data={data} spaces={spaces} notice={landing.notice} choose={landing.choose} part={landing.part} actions={actions} />}
    </Titled>
  );
}

/** Changing one of your connections directly, then showing it, your list and what needs you as they are now. */
function connectionPageActions(id: string): ConnectionPageActions {
  const path = `/api/connections/${id}`;
  const fresh = () => Promise.all([reload(path), reload('/api/connections'), reload('/api/waiting')]);
  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await fresh();
    } catch (error) {
      if (error instanceof ApiError && [404, 409].includes(error.status)) await fresh();
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
  const parts: PartActions = {
    ...placeActions(() => reload(path)),
    connect: async (_again, act) => {
      const answer = await signInAgain(id, act);
      return answer && 'problem' in answer ? answer.problem : undefined;
    },
    // Repositories are chosen for one space at a time, below.
    toChoose: async () => ({ problem: 'Choose the space first.' }),
    choose: async () => 'Choose the space first.',
  };
  return {
    parts,
    choosing: (space) => ({
      toChoose: async (_connection, kind) => {
        try {
          return await api<{ places: PlaceToChooseData[]; cut: boolean }>(`/api/spaces/${space}/connections/${id}/${kind}`);
        } catch (error) {
          if (error instanceof ApiError && (error.status === 404 || error.status === 409)) await reload(path);
          return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
        }
      },
      choose: (_connection, kind, resource) => run(() => api(`/api/spaces/${space}/connections/${id}/${kind}`, { resource })),
    }),
    use: (spaces) => run(() => api(`${path}/spaces`, { spaces })),
    removeFrom: (space) => run(() => api(`${path}/spaces/${space}/remove`, {})),
    removePlace: (place) => run(() => api(`/api/places/${place}/remove`, {})),
    rename: async (name) => {
      try {
        await api(`${path}/name`, { name });
        await fresh();
      } catch (error) {
        return { field: error instanceof ApiError ? error.field : undefined, message: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
      }
    },
    disconnect: async () => {
      try {
        await api(`${path}/disconnect`, {});
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) return error instanceof Error ? error.message : 'Something went wrong. Try again.';
      }
      await Promise.all([reload('/api/connections'), reload('/api/waiting')]);
      navigate('/connections');
    },
    signInAgain: (act) => signInAgain(id, act),
  };
}

/**
 * What a connection's parts do through one of its places, such as saving a mailbox's signature or
 * letting a service's tool run at once, then showing them as they are now.
 */
function placeActions(fresh: () => Promise<void>): Pick<PartActions, 'neverRead' | 'conversations' | 'suggestSignature' | 'signature' | 'tools' | 'acceptTools'> {
  return {
    neverRead: async (placeId, change, entry) => {
      try {
        await api(`/api/places/${placeId}/never-read`, { change, ...entry });
        await fresh();
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) await fresh();
        return error instanceof Error ? error.message : 'Something went wrong. Try again.';
      }
    },
    conversations: async (placeId, words) => {
      try {
        return await api<ConversationsToChoose>(`/api/places/${placeId}/never-read${words ? `?name=${encodeURIComponent(words)}` : ''}`);
      } catch {
        return { problem: 'unreachable' };
      }
    },
    suggestSignature: async (placeId) => {
      try {
        const { suggestion, none } = await api<{ suggestion: SuggestedSignature | null; none?: NoSignature }>(`/api/places/${placeId}/signature`);
        return suggestion ?? { none: none ?? 'none shared' };
      } catch {
        return { none: 'unreachable' };
      }
    },
    tools: async (placeId) => {
      try {
        return await api<ServiceToolsData>(`/api/places/${placeId}/tools`);
      } catch {
        return { problem: 'unreachable' };
      }
    },
    acceptTools: async (placeId, tools, runs) => {
      try {
        // One tool as it was shown, or a list, each as it was shown.
        await api(`/api/places/${placeId}/tools`, tools.length === 1 ? { tool: tools[0].name, fingerprint: tools[0].fingerprint, runs } : { tools: tools.map((tool) => ({ tool: tool.name, fingerprint: tool.fingerprint })), runs });
      } catch (error) {
        return error instanceof Error ? error.message : 'Something went wrong. Try again.';
      }
    },
    signature: async (placeId, saved) => {
      try {
        await api(`/api/places/${placeId}/signature`, saved);
        await fresh();
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) await fresh();
        return error instanceof Error ? error.message : 'Something went wrong. Try again.';
      }
    },
  };
}

/** Renaming a space, then showing it, and the sidebar, with its new name. */
function renameSpace(spaceId: string) {
  return async (name: string) => {
    try {
      await api(`/api/spaces/${spaceId}`, { name });
      await Promise.all([reload(`/api/spaces/${spaceId}`), reload('/api/spaces')]);
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
}

/** Turning model processing on or off in a space, then showing the space as it is now. */
function modelProcessing(spaceId: string) {
  return async (on: boolean) => {
    try {
      await api(`/api/spaces/${spaceId}/model-processing`, { on });
      await reload(`/api/spaces/${spaceId}`);
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
}

/** Archiving a space or reopening it, then showing it, and the sidebar, as they are now. */
function archiveSpace(spaceId: string) {
  return async (archived: boolean) => {
    try {
      await api(`/api/spaces/${spaceId}/archive`, { archived });
      await Promise.all([reload(`/api/spaces/${spaceId}`), reload('/api/spaces')]);
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
}

/** Deleting a space for good, then going to where it was: the space it was in, or Home. */
function deleteSpace(spaceId: string) {
  return async () => {
    try {
      const { parentId } = await api<{ parentId: string | null }>(`/api/spaces/${spaceId}/delete`, {});
      await reload('/api/spaces');
      navigate(parentId ? `/spaces/${parentId}` : '/');
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
}

function SpacePage({ id, view }: { id: string; view: SpaceView }) {
  const { data: space, error } = useLoad<SpaceData>(`/api/spaces/${id}`);
  // What deleting it takes, for its admins once it's archived itself.
  const deletion = useLoad<DeletionData>(view === 'settings' && space?.admin && !space.personal && archivedItself(space) ? `/api/spaces/${id}/deletion` : '');
  const guidance = view === 'rules' || view === 'skills' || (space?.private && view === 'members');
  const rulesLoad = useLoad<{ rules: RuleData[]; includes: IncludeSummary[] }>(view === 'rules' || (space?.private && view === 'members') ? `/api/spaces/${id}/rules` : '');
  const skillsLoad = useLoad<{ skills: SkillSummary[]; hidden: IncludeSummary[]; waiting: WaitingSkill[] }>(view === 'skills' ? `/api/spaces/${id}/skills` : '');
  // What the person could include here, for the form that includes it.
  const includable = useLoad<IncludableData>(guidance ? `/api/spaces/${id}/includable` : '').data;
  const rules = rulesLoad.data?.rules;
  const skills = skillsLoad.data?.skills;
  const overview = useLoad<OverviewData>(view === 'overview' ? `/api/spaces/${id}/overview` : '');
  const tasks = useLoad<TasksData>(view === 'tasks' ? `/api/spaces/${id}/tasks` : '');
  const pages = useList<PagesData>(view === 'pages' ? `/api/spaces/${id}/pages` : undefined);
  const collections = useList<PagesData>(view === 'collections' ? `/api/spaces/${id}/pages` : undefined, { collections: '1' });
  const sources = useList<SourcesData>(view === 'sources' ? `/api/spaces/${id}/sources` : undefined);
  const connections = useLoad<SpaceConnectionsData>(view === 'connections' ? `/api/spaces/${id}/connections` : '');
  // Back from connecting, or using one of yours, here: said once, and not again after a reload.
  const [landing] = useState(() => {
    const search = new URLSearchParams(location.search);
    const outcome = search.get('connection');
    if (outcome === 'connected') return { outcome, name: recallConnecting() };
    if (outcome === 'used') return { outcome, name: search.get('name')?.slice(0, 120) ?? undefined };
    return undefined;
  });
  useEffect(() => {
    if (landing) history.replaceState(null, '', location.pathname);
  }, [landing]);
  return (
    <Titled title={space?.name ?? 'Space'}>
      {error?.status === 404 && <ScreenHeader title="There’s no space here" meta="It may have been removed, or you can’t open it." />}
      {failed(error) && <LoadFailed paths={[`/api/spaces/${id}`]} />}
      {space && !error && (
        <Space space={space} view={space.private && view === 'members' ? 'rules' : view}>
          {failed(rulesLoad.error, skillsLoad.error, pages.error, collections.error, sources.error, overview.error) && (
            <LoadFailed paths={[pages.path, collections.path, sources.path, view === 'rules' ? `/api/spaces/${id}/rules` : '', view === 'skills' ? `/api/spaces/${id}/skills` : '', view === 'overview' ? `/api/spaces/${id}/overview` : ''].filter(Boolean)} />
          )}
          {view === 'overview' && overview.data && <Overview space={space} data={overview.data} write={writeOverview(id)} />}
          {view === 'pages' && <Pages space={space} data={pages.data} filters={pages.filters} onFilters={pages.change} create={newPage(id)} />}
          {view === 'collections' && <Pages space={space} data={collections.data} filters={collections.filters} onFilters={collections.change} collections />}
          {view === 'sources' && <Sources space={space} data={sources.data} filters={sources.filters} onFilters={sources.change} actions={documentActions(id, () => reload(sources.path))} />}
          {(view === 'rules' || (space.private && view === 'members')) && rules && <Rules space={space} rules={rules} includes={rulesLoad.data?.includes} includable={includable} actions={ruleActions(id)} />}
          {view === 'skills' && skills && <Skills space={space} skills={skills} hidden={skillsLoad.data?.hidden} waiting={skillsLoad.data?.waiting} includable={includable} actions={ruleActions(id)} />}
          {view === 'members' && !space.private && <Members space={space} actions={memberActions(id)} />}
          {view === 'tasks' && failed(tasks.error) && <LoadFailed paths={[`/api/spaces/${id}/tasks`]} />}
          {view === 'tasks' && tasks.data && <Tasks space={space} data={tasks.data} actions={taskActions(id)} />}
          {view === 'connections' && failed(connections.error) && <LoadFailed paths={[`/api/spaces/${id}/connections`]} />}
          {view === 'connections' && connections.data && <Connections space={space} data={connections.data} notice={landing && landedSaid(landing, space)} signInAgain={signInAgain} />}
          {view === 'settings' && (
            <SpaceSettings
              space={space}
              rename={renameSpace(id)}
              share={shareSpace(id)}
              archive={archiveSpace(id)}
              deletion={{ takes: deletion.data, remove: deleteSpace(id) }}
              modelProcessing={modelProcessing(id)}
            />
          )}
        </Space>
      )}
    </Titled>
  );
}

/** What's said at the top of a space's Connections, back from connecting there or using one of yours there. */
function landedSaid({ outcome, name }: { outcome: string; name?: string }, space: SpaceData): string {
  const here = spaceNamed(space);
  if (outcome === 'used') return `Your assistant now uses ${name ?? 'it'} in ${here}.`;
  return name ? `${name} is connected, and your assistant uses it in ${here}.` : `It’s connected, and your assistant uses it in ${here}.`;
}

/**
 * A long list, such as a space's pages, as the search, type, order and place in the address ask,
 * so the back button returns to the same list. While a new answer is on its way, the last one stays.
 */
function useList<T>(path: string | undefined, fixed: Record<string, string> = {}) {
  const search = new URLSearchParams(location.search);
  const filters: PageFilters = {
    q: search.get('q') ?? '',
    type: search.get('type') ?? '',
    sort: (['recent', 'name', 'match'] as const).find((order) => order === search.get('sort')) satisfies PageOrder | undefined,
    from: Math.max(0, Number.parseInt(search.get('from') ?? '0', 10) || 0),
    archived: search.get('archived') === '1',
  };
  const query = new URLSearchParams();
  if (filters.q.trim()) query.set('q', filters.q.trim());
  if (filters.type) query.set('type', filters.type);
  if (filters.sort) query.set('sort', filters.sort);
  if (filters.from) query.set('from', String(filters.from));
  if (filters.archived) query.set('archived', '1');
  const api = new URLSearchParams({ ...fixed, ...Object.fromEntries(query) });
  api.delete('from');
  if (filters.from) api.set('offset', String(filters.from));
  const address = path ? `${path}${api.size ? `?${api}` : ''}` : '';
  const { data, error } = useLoad<T>(address);
  const last = useRef<T>(undefined);
  if (data) last.current = data;
  const change = useCallback((next: PageFilters) => {
    const address = new URLSearchParams();
    if (next.q.trim()) address.set('q', next.q.trim());
    if (next.type) address.set('type', next.type);
    if (next.sort) address.set('sort', next.sort);
    if (next.from) address.set('from', String(next.from));
    if (next.archived) address.set('archived', '1');
    // Typing a search, or clearing it, replaces the address instead of adding to the history.
    navigate(`${location.pathname}${address.size ? `?${address}` : ''}`, { replace: next.q !== (new URLSearchParams(location.search).get('q') ?? '') });
  }, []);
  return { data: data ?? last.current, error, path: address, filters, change };
}

function SourcePage({ id }: { id: string }) {
  // A document opens at the part holding the place asked for, such as where a passage is.
  const at = Number.parseInt(new URLSearchParams(useAddress().split('?')[1] ?? '').get('at') ?? '', 10);
  const path = `/api/sources/${id}${Number.isFinite(at) && at > 0 ? `?at=${at}` : ''}`;
  const { data: loaded, error } = useLoad<SourceData>(path);
  // While another part is on its way, the last one stays.
  const last = useRef<SourceData>(undefined);
  if (loaded) last.current = loaded;
  const data = loaded ?? (last.current?.id === id ? last.current : undefined);
  return (
    <Titled title={data ? sourceName(data) : 'Source'}>
      {error?.status === 404 && <ScreenHeader title="There’s no source here" meta="It may have been removed, or you can’t open it." />}
      {failed(error) && <LoadFailed paths={[path]} />}
      {data && !error && <Source source={data} actions={data.document ? documentActions(data.space.id, () => reload(path)) : undefined} />}
    </Titled>
  );
}

/**
 * Your documents in a space: a file sent to a link of its own, the same way an assistant sends
 * one, then opened; and removing one, or putting it back, directly, then showing it as it is now.
 */
function documentActions(spaceId: string, fresh: () => Promise<void>): DocumentActions {
  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await fresh();
    } catch (error) {
      if (error instanceof ApiError && [404, 409].includes(error.status)) await fresh();
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
  return {
    add: async (file, replaces) => {
      try {
        const { link } = await api<{ link: string }>(`/api/spaces/${spaceId}/documents/link`, { name: file.name, ...(replaces && { replaces }) });
        const sent = await fetch(link, { method: 'PUT', body: file });
        const said = (await sent.text()).trim();
        const kept = sent.headers.get('location');
        // Kept, or the same file there already: either way it opens.
        if (sent.ok && kept) return { id: kept.split('/').at(-1)! };
        return { problem: said || 'Something went wrong. Try again.' };
      } catch (error) {
        return { problem: error instanceof ApiError ? error.message : 'Homing can’t be reached right now. Check your connection and try again.' };
      }
    },
    remove: (id) => run(() => api(`/api/sources/${id}/remove`, {})),
    restore: (id) => run(() => api(`/api/sources/${id}/restore`, {})),
  };
}

function PagePage({ id }: { id: string }) {
  const { data, error } = useLoad<PageData>(`/api/pages/${id}`);
  // A collection's pages, by name, fifty at a time.
  const [from, setFrom] = useState(0);
  const gatheredPath = data && data.gathers > 0 ? `/api/spaces/${data.space.id}/pages?in=${id}&sort=name${from ? `&offset=${from}` : ''}` : '';
  const gathered = useLoad<PagesData>(gatheredPath).data;
  return (
    <Titled title={data?.title ?? 'Page'}>
      {error?.status === 404 && <ScreenHeader title="There’s no page here" meta="It may have been removed, or you can’t open it." />}
      {failed(error) && <LoadFailed paths={[`/api/pages/${id}`]} />}
      {data && !error && <Page page={data} actions={pageActions(data, gatheredPath)} gathered={gathered} gatheredFrom={from} onGatheredFrom={setFrom} />}
    </Titled>
  );
}

/** Everything that changed, fifty at a time, with the place in the list in the address. */
function ChangesPage() {
  const search = new URLSearchParams(location.search);
  const from = Math.max(0, Number.parseInt(search.get('from') ?? '0', 10) || 0);
  // What changed in archived spaces and pages shows only when asked for, which the address keeps too.
  const withArchived = search.get('archived') === '1';
  const path = `/api/changes?offset=${from}${withArchived ? '&archived=1' : ''}`;
  const { shown, updating, error } = useChanges(path, withArchived);
  if (failed(error)) return <LoadFailed paths={[path]} />;
  const data = shown?.data;
  const go = (from: number, archived: boolean) => {
    const next = new URLSearchParams();
    if (from) next.set('from', String(from));
    if (archived) next.set('archived', '1');
    navigate(`/changes${next.size ? `?${next}` : ''}`);
  };
  return (
    <Changes
      changes={data?.changes}
      more={data?.more ?? false}
      from={from}
      onFrom={(next) => {
        go(next, withArchived);
        scrollTo({ top: 0 });
      }}
      archived={data?.archived}
      withArchived={shown?.withArchived ?? withArchived}
      onArchived={(include) => go(0, include)}
      updating={updating}
    />
  );
}

/** Searching everything, with the search, the kind shown and the place in the list in the address. */
function SearchPage() {
  const search = new URLSearchParams(location.search);
  const query = search.get('q')?.trim() ?? '';
  const kind = (['pages', 'tasks', 'documents', 'sources', 'rules', 'skills', 'spaces'] as const).find((candidate) => candidate === search.get('kind')) ?? 'all';
  const from = Math.max(0, Number.parseInt(search.get('from') ?? '0', 10) || 0);
  const { data, error } = useLoad<SearchData>(query ? `/api/search?q=${encodeURIComponent(query)}` : '');
  const go = (next: { kind?: SearchKind; from?: number }) => {
    const address = new URLSearchParams({ q: query });
    if ((next.kind ?? kind) !== 'all') address.set('kind', next.kind ?? kind);
    if (next.from) address.set('from', String(next.from));
    navigate(`/search?${address}`);
    scrollTo({ top: 0 });
  };
  if (failed(error)) return <LoadFailed paths={[`/api/search?q=${encodeURIComponent(query)}`]} />;
  return <Search data={data} query={query} kind={kind} from={from} onKind={(next) => go({ kind: next, from: 0 })} onFrom={(next) => go({ from: next })} />;
}

/** Writing a space's overview, then showing it as it is now. */
function writeOverview(spaceId: string): WriteOverview {
  return async (text, shared, item) => {
    try {
      await api(`/api/spaces/${spaceId}/overview`, { text, shared, ...(item && { item }) });
      await reload(`/api/spaces/${spaceId}/overview`);
    } catch (error) {
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
}

/** Starting a page in a space. */
function newPage(spaceId: string): NewPage {
  return async (input) => {
    try {
      return await api<{ id: string }>(`/api/spaces/${spaceId}/pages`, input);
    } catch (error) {
      return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
    }
  };
}

/** Writing on a page directly, then showing it as it is now, with the pages it gathers. */
function pageActions(page: PageData, gatheredPath: string): PageActions {
  const run = async (action: () => Promise<unknown>) => {
    const fresh = () => Promise.all([reload(`/api/pages/${page.id}`), gatheredPath && reload(gatheredPath)]);
    try {
      await action();
      await fresh();
    } catch (error) {
      // Gone, refused or changed meanwhile: show the page as it is now, with the reason.
      if (error instanceof ApiError && [403, 404, 409].includes(error.status)) await fresh();
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
  return {
    add: (text, shared) => run(() => api(`/api/pages/${page.id}/items`, { text, shared })),
    correct: (itemId, text, shared) => run(() => api(`/api/items/${itemId}`, { text, shared })),
    gather: (pageId, shared) => run(() => api(`/api/pages/${page.id}/gather`, { pageId, shared })),
    ungather: (pageId, shared) => run(() => api(`/api/pages/${page.id}/gather/remove`, { pageId, shared })),
    join: (collectionId, shared) => run(() => api(`/api/pages/${collectionId}/gather`, { pageId: page.id, shared })),
    leave: (collectionId, shared) => run(() => api(`/api/pages/${collectionId}/gather/remove`, { pageId: page.id, shared })),
    archive: (archived) => run(() => api(`/api/pages/${page.id}/archive`, { archived })),
    find: async (query, collections) => {
      const search = new URLSearchParams({ sort: query ? 'match' : 'name', ...(query && { q: query }), ...(collections && { collections: '1' }) });
      try {
        return (await api<PagesData>(`/api/spaces/${page.space.id}/pages?${search}`)).pages;
      } catch {
        return [];
      }
    },
    publication: async (itemId) => {
      try {
        return await api<PublicationData>(`/api/items/${itemId}/publication`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    // Shared directly, as the person: what they were shown, in the space it was shown for, and the page as it is now.
    publish: (itemId, shown) => run(() => api(`/api/items/${itemId}/publish`, { shown, space: page.space.id })),
  };
}

/** Changing rules and what's included directly, then showing the rules and skills as they are now. */
function ruleActions(spaceId: string): RuleActions {
  const fresh = () => Promise.all([reload(`/api/spaces/${spaceId}/rules`), reload(`/api/spaces/${spaceId}/skills`), reload(`/api/spaces/${spaceId}/includable`)]);
  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await fresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) await fresh();
      return error instanceof Error ? error.message : 'Something went wrong. Try again.';
    }
  };
  return {
    add: (input) => run(() => api(`/api/spaces/${spaceId}/rules`, input)),
    edit: (id, text) => run(() => api(`/api/rules/${id}`, { text })),
    remove: (id) => run(() => api(`/api/rules/${id}/remove`, {})),
    include: (input) => run(() => api(`/api/spaces/${spaceId}/includes`, input)),
    stopIncluding: (id) => run(() => api(`/api/includes/${id}/remove`, { space: spaceId })),
  };
}

function AdminPage() {
  const { data, error } = useLoad<AdminData>('/api/admin');
  if (error?.status === 403) return <ScreenHeader title="Looking after Homing" meta="Only whoever looks after Homing sees this page." />;
  if (failed(error)) return <LoadFailed paths={['/api/admin']} />;
  if (!data) return null;
  return (
    <Admin
      data={data}
      invite={async (email) => {
        try {
          return await api<InviteMade>('/api/invites', { email });
        } catch (error) {
          return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
        }
      }}
      setModelLimit={async (limit) => {
        try {
          await api('/api/admin/model-limit', { limit });
          await reload('/api/admin');
        } catch (error) {
          return error instanceof Error ? error.message : 'Something went wrong. Try again.';
        }
      }}
    />
  );
}

function SkillPage({ id }: { id: string }) {
  const { data, error } = useLoad<SkillData>(`/api/skills/${id}`);
  return (
    <Titled title={data?.name ?? 'Skill'}>
      {error?.status === 404 && <ScreenHeader title="There’s no skill here" meta="It may have been removed, or it doesn’t reach you." />}
      {failed(error) && <LoadFailed paths={[`/api/skills/${id}`]} />}
      {data && !error && <Skill skill={data} />}
    </Titled>
  );
}

/** Names the browser tab after the screen. */
function Titled({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = title === 'Home' ? 'Homing' : `${title} | Homing`;
  }, [title]);
  return <>{children}</>;
}

"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { PeoplePage } from "@byline/newsroom-screens/people/PeoplePage";
import { PersonEditor } from "@byline/newsroom-screens/people/PersonEditor";
import {
  peopleQuery,
  type PeopleQuery,
} from "@byline/newsroom-screens/people/people-model";
import { peopleKeys } from "@byline/newsroom-screens/people/people-query";
import type { PersonWork } from "@byline/newsroom-screens/people/person-form";
import { weeklyWildcatTheme } from "@byline/theme-weekly-wildcat";
import { themeTokensToCssVariables } from "@byline/ui";
import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@byline/newsroom-ui/ui/alert-dialog";
import { Button } from "@byline/newsroom-ui/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@byline/newsroom-ui/ui/empty";
import { UserRoundX } from "lucide-react";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { useMediaWorkspace } from "../media/MediaWorkspaceShell";
import type { MediaPicker } from "@byline/newsroom-screens/workspace/media-picker";
import { PersonAccessPanel } from "./PersonAccessPanel";
import { TeamNav } from "../roles/TeamNav";
import { AccountTabs } from "../account/AccountTabs";
import { useNewsroomRoutes } from "../shell/account";
import { peopleHistory } from "./people-history";
import { useLeaveGuard, useShellNavigation } from "../shell/navigation";
import { createPayloadPeopleApi } from "./payload-people-api";

const previewStyle = themeTokensToCssVariables(
  weeklyWildcatTheme.tokens,
) as CSSProperties;

/** Global sidebar throughout. Person selection and list state live in the URL. */
export function NewsroomPeopleScreen({ self = false, embedded = false }: { self?: boolean; embedded?: boolean }) {
  const Container = embedded ? "section" : "main";
  return (
    <AdminRoot toaster={false} className="byline-people">
      <Container
        className={embedded ? "flex w-full min-w-0 flex-col gap-5" : "mx-auto flex w-full min-w-0 max-w-[1240px] flex-col gap-5 px-4 py-6 lg:px-6"}
        data-byline-people-screen=""
      >
        <PeopleBody self={self} embedded={embedded} />
      </Container>
    </AdminRoot>
  );
}

function PeopleBody({ self, embedded }: { self: boolean; embedded: boolean }) {
  const routes = useNewsroomRoutes();
  const params = useSearchParams();
  const query = peopleQuery(new URLSearchParams(params?.toString()));
  const candidate = Number(params?.get("person"));
  const personId =
    Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null;
  const { navigate } = useShellNavigation();
  const { pick } = useMediaWorkspace();
  const media = useMemo<MediaPicker>(
    () => ({
      available: () => true,
      label: "Choose photo",
      pick: async () =>
        (
          await pick({
            kind: "image",
            restrictedKind: "image",
            title: "Choose portrait",
            confirmLabel: "Use portrait",
            multiple: false,
          })
        ).map((asset) => ({
          id: asset.id,
          title: asset.filename,
          previewUrl: asset.previewUrl,
          mimeType: asset.mimeType,
        })),
    }),
    [pick],
  );
  const api = useMemo(() => createPayloadPeopleApi(routes.api), [routes.api]);
  const cache = useQueryClient();
  const work = useRef<PersonWork | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const onWorkChange = useCallback((next: PersonWork | null) => {
    work.current = next;
    setBusy(Boolean(next?.saving));
  }, []);
  const guard = useCallback((proceed: () => void) => {
    if (work.current?.dirty || work.current?.saving) setPending(() => proceed);
    else proceed();
  }, []);
  useLeaveGuard(() => ({
    modified: work.current?.dirty ?? false,
    saving: work.current?.saving ?? false,
    explicit: true,
    description: "Your changes to this public profile haven’t been saved.",
    discard: () => {
      work.current?.discard();
      work.current = null;
    },
  }));
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (work.current?.dirty || work.current?.saving) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, []);
  peopleHistory.useGuard({
    dirty: () => Boolean(work.current?.dirty || work.current?.saving),
    ask: guard,
    location: `${self}:${params?.toString()}`,
  });
  const href = (id: number | null, nextQuery = query) => {
    const search = new URLSearchParams();
    if (embedded) search.set("tab", "people");
    if (nextQuery.view !== "active") search.set("view", nextQuery.view);
    if (nextQuery.search) search.set("search", nextQuery.search);
    if (nextQuery.page > 1) search.set("page", String(nextQuery.page));
    if (id) search.set("person", String(id));
    return `${routes.admin}/${embedded ? "site" : "people"}${search.size ? `?${search}` : ""}`;
  };
  const open = (id: number | null) =>
    guard(() =>
      peopleHistory.push(
        href(id, peopleQuery(new URLSearchParams(window.location.search))),
      ),
    );
  const changeQuery = (next: PeopleQuery) => {
    // Native URL updates can precede Next's concurrent render. Compose only
    // the changed controls onto the live URL so a quick search after a tab
    // click cannot restore the previous tab.
    const latest = peopleQuery(new URLSearchParams(window.location.search));
    const viewChanged = next.view !== query.view;
    const searchChanged = next.search !== query.search;
    peopleHistory.replace(
      href(null, {
        view: viewChanged ? next.view : latest.view,
        search: searchChanged ? next.search : latest.search,
        page: viewChanged || searchChanged ? 1 : next.page,
      }),
    );
  };
  const detail = useQuery({
    queryKey: peopleKeys.detail(personId, self),
    queryFn: () => (self ? api.profile() : api.detail(personId!)),
    enabled: self || personId !== null,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () =>
    guard(() => {
      work.current?.discard();
      void detail.refetch().then((result) => {
        if (!result.isError) setReloadKey((key) => key + 1);
      });
    });

  return (
    <>
      {self || personId !== null ? (
        detail.isPending ? (
          <div className="grid gap-6" aria-busy="true" aria-label="Loading profile">
            <Skeleton className="h-8 w-48" />
            <div className="flex items-center gap-4">
              <Skeleton className="size-20 rounded-full" />
              <div className="grid gap-2">
                <Skeleton className="h-7 w-56" />
                <Skeleton className="h-4 w-32" />
              </div>
            </div>
            <div className="grid gap-6 min-[1180px]:grid-cols-[minmax(0,1fr)_20rem]">
              <Skeleton className="h-96 rounded-xl" />
              <Skeleton className="h-64 rounded-xl" />
            </div>
          </div>
        ) : detail.isError ? (
          <Empty role="alert" className="rounded-xl border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UserRoundX aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>Profile unavailable</EmptyTitle>
              <EmptyDescription>{detail.error.message}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void detail.refetch()}
              >
                Try again
              </Button>
              {!self ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => open(null)}>
                  Back to People
                </Button>
              ) : null}
            </EmptyContent>
          </Empty>
        ) : detail.data ? (
          <PersonEditor
            key={`${self}:${detail.data.person.id}:${reloadKey}`}
            api={api}
            detail={detail.data}
            self={self}
            media={media}
            previewStyle={previewStyle}
            onWorkChange={onWorkChange}
            onBack={self ? undefined : () => open(null)}
            toolbarStart={self ? <AccountTabs current="profile" hasProfile /> : undefined}
            backHref={href(null)}
            onNavigate={navigate}
            onReload={reload}
            accessPanel={!self && detail.data.capabilities.manageAccess ? (
              <PersonAccessPanel
                api={api}
                detail={detail.data}
                onSaved={(saved) => {
                  cache.setQueryData(peopleKeys.detail(personId, self), saved);
                  void cache.invalidateQueries({ queryKey: ["people", "list"] });
                }}
              />
            ) : undefined}
            onSaved={(saved) => {
              cache.setQueryData(peopleKeys.detail(personId, self), saved);
              void cache.invalidateQueries({ queryKey: ["people", "list"] });
            }}
          />
        ) : (
          <Empty className="rounded-xl border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UserRoundX aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>My profile</EmptyTitle>
              <EmptyDescription>
                Your account does not have a public byline profile yet. Ask an
                editor to link one.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      ) : (
        <PeoplePage
          api={api}
          query={query}
          onQueryChange={changeQuery}
          href={(id) => href(id)}
          onOpen={open}
          nav={<TeamNav current="people" />}
        />
      )}
      <AlertDialog
        open={pending !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPending(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {busy
                ? "Wait for the current operation to finish before leaving this profile."
                : "Your changes to this public profile haven’t been saved."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => {
                const proceed = pending;
                work.current?.discard();
                work.current = null;
                setPending(null);
                proceed?.();
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

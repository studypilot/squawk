import { markdownPreview } from "@squawk/shared"
import type { Site, Squawk } from "@squawk/shared"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router"
import { listSites, listSquawks, setSquawkRead, updateSquawkStatus } from "../api/client"
import type { SquawkStatusFilter } from "../api/client"
import { usePagedQuery, useQuery } from "../api/hooks"
import { Author } from "../components/author"
import { EmptyState } from "../components/empty-state"
import { GuestsPanel } from "../components/guests-panel"
import { BubbleIcon, CheckIcon, ChevronDownIcon, InboxIcon, SearchIcon } from "../components/icons"
import { useViewerIsGuest } from "../components/layout"
import { Menu } from "../components/menu"
import { ErrorNotice } from "../components/notice"
import { RelativeTime } from "../components/relative-time"
import { ScreenshotThumbnail } from "../components/screenshot-with-pin"
import { Segmented } from "../components/segmented"
import { Skeleton, SkeletonRows } from "../components/skeleton"
import { StatusChip } from "../components/status-chip"
import { useToast } from "../components/toast"
import { WorkingIndicator } from "../components/working"
import { truncate } from "../lib/format"
import { squawkLink } from "../lib/links"

const STATUS_OPTIONS: ReadonlyArray<{ value: SquawkStatusFilter; label: string }> = [
   { value: "open", label: "Open" },
   { value: "resolved", label: "Resolved" },
   { value: "all", label: "All" }
]

function parseStatus(value: string | null): SquawkStatusFilter {
   return value === "resolved" || value === "all" ? value : "open"
}

function isTypingTarget(target: EventTarget | null): boolean {
   if (!(target instanceof HTMLElement)) {
      return false
   }
   return (
      target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
      target.closest("[role='dialog']") !== null
   )
}

export function SitePage() {
   const siteKey = useParams().key ?? ""
   const [searchParams, setSearchParams] = useSearchParams()
   const status = parseStatus(searchParams.get("status"))
   const unreadOnly = searchParams.get("unread") === "1"
   const [page, setPage] = useState("")
   const [search, setSearch] = useState("")
   const [selectedId, setSelectedId] = useState<string | null>(null)
   const searchInput = useRef<HTMLInputElement>(null)
   const [guestsOpen, setGuestsOpen] = useState(false)
   const navigate = useNavigate()
   const showToast = useToast()
   // Guests cannot invite; the button appears once the viewer is known to be a member.
   const canInvite = useViewerIsGuest() === false

   const sites = useQuery("sites", listSites)
   const site: Site | undefined = sites.data?.find(candidate => candidate.key === siteKey)

   const squawks = usePagedQuery(`${siteKey}\n${status}\n${unreadOnly}`, cursor =>
      listSquawks({ site: siteKey, status, cursor, unread: unreadOnly })
   )

   const pages = useMemo(
      () => [...new Set(squawks.items.map(squawk => squawk.page))].sort(),
      [squawks.items]
   )
   const pageOptions = page === "" || pages.includes(page) ? pages : [page, ...pages]
   const normalizedSearch = search.trim().toLowerCase()
   const visible = squawks.items.filter(
      squawk =>
         (page === "" || squawk.page === page) &&
         (normalizedSearch === "" || squawk.body.toLowerCase().includes(normalizedSearch))
   )
   const selectedIndex = visible.findIndex(squawk => squawk.id === selectedId)

   function changeStatus(value: SquawkStatusFilter) {
      const next = new URLSearchParams(searchParams)
      if (value === "open") {
         next.delete("status")
      } else {
         next.set("status", value)
      }
      setSearchParams(next)
   }

   function toggleUnreadOnly() {
      const next = new URLSearchParams(searchParams)
      if (unreadOnly) {
         next.delete("unread")
      } else {
         next.set("unread", "1")
      }
      setSearchParams(next)
   }

   const toggleStatus = useCallback(
      async (squawk: Squawk) => {
         const nextStatus = squawk.status === "open" ? "resolved" : "open"
         try {
            await updateSquawkStatus(squawk.id, nextStatus)
            showToast(`${nextStatus === "resolved" ? "Resolved" : "Reopened"} #${squawk.number}`)
            squawks.reload()
            sites.reload()
         } catch (caught) {
            showToast(caught instanceof Error ? caught.message : "Updating the status failed.")
         }
      },
      [showToast, squawks, sites]
   )

   const toggleRead = useCallback(
      async (squawk: Squawk) => {
         try {
            await setSquawkRead(squawk.id, squawk.unread)
            showToast(`Marked #${squawk.number} as ${squawk.unread ? "read" : "unread"}`)
            squawks.reload()
            sites.reload()
         } catch (caught) {
            showToast(caught instanceof Error ? caught.message : "Updating the read state failed.")
         }
      },
      [showToast, squawks, sites]
   )

   useEffect(() => {
      function onKeyDown(event: KeyboardEvent) {
         if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
            event.preventDefault()
            searchInput.current?.focus()
            searchInput.current?.select()
            return
         }
         if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) {
            return
         }
         if (event.key === "/") {
            event.preventDefault()
            searchInput.current?.focus()
            return
         }
         if (visible.length === 0) {
            return
         }
         if (event.key === "j" || event.key === "ArrowDown") {
            event.preventDefault()
            const next = visible[Math.min(visible.length - 1, selectedIndex + 1)]
            if (next !== undefined) {
               setSelectedId(next.id)
            }
            return
         }
         if (event.key === "k" || event.key === "ArrowUp") {
            event.preventDefault()
            const next = visible[Math.max(0, selectedIndex === -1 ? 0 : selectedIndex - 1)]
            if (next !== undefined) {
               setSelectedId(next.id)
            }
            return
         }
         const selected = selectedIndex === -1 ? undefined : visible[selectedIndex]
         if (selected === undefined) {
            return
         }
         if (event.key === "Enter") {
            event.preventDefault()
            void navigate(squawkLink(selected.id))
            return
         }
         if (event.key === "r") {
            event.preventDefault()
            void toggleStatus(selected)
            return
         }
         if (event.key === "u") {
            event.preventDefault()
            void toggleRead(selected)
         }
      }
      document.addEventListener("keydown", onKeyDown)
      return () => document.removeEventListener("keydown", onKeyDown)
   }, [visible, selectedIndex, navigate, toggleStatus, toggleRead])

   useEffect(() => {
      if (selectedIndex === -1) {
         return
      }
      document
         .querySelector(`[data-squawk-id="${CSS.escape(selectedId ?? "")}"]`)
         ?.scrollIntoView({ block: "nearest" })
   }, [selectedIndex, selectedId])

   const initialLoading = squawks.loading && squawks.items.length === 0
   const emptyFiltered = squawks.items.length > 0 && visible.length === 0
   const emptyList = !squawks.loading && squawks.error === undefined && squawks.items.length === 0

   return (
      <>
         <header className="page-header">
            <div>
               <nav className="breadcrumb" aria-label="Breadcrumb">
                  <Link to="/">Sites</Link>
                  <span className="breadcrumb-separator">/</span>
               </nav>
               <h1 className="page-title page-title-site">
                  <span className="site-key">{siteKey}</span>
                  {site?.displayName != null && (
                     <span className="site-display-name">{site.displayName}</span>
                  )}
               </h1>
            </div>
            {(site !== undefined || canInvite) && (
               <div className="site-counts">
                  {site !== undefined && (
                     <>
                        <span className="count-chip">{site.openCount} open</span>
                        <span className="text-2">{site.resolvedCount} resolved</span>
                     </>
                  )}
                  {canInvite && (
                     <button
                        type="button"
                        className="button button-secondary button-small"
                        aria-expanded={guestsOpen}
                        onClick={() => setGuestsOpen(open => !open)}
                     >
                        Guests
                     </button>
                  )}
               </div>
            )}
         </header>
         {canInvite && guestsOpen && <GuestsPanel siteKey={siteKey} />}

         <div className="toolbar">
            <Segmented
               value={status}
               options={STATUS_OPTIONS}
               onChange={changeStatus}
               label="Status"
            />
            <button
               type="button"
               className={unreadOnly ? "filter-chip filter-chip-active" : "filter-chip"}
               aria-pressed={unreadOnly}
               onClick={toggleUnreadOnly}
            >
               <span className="unread-dot" aria-hidden="true" />
               Unread
               {site !== undefined && site.unreadCount > 0 && (
                  <span className="filter-chip-count">{site.unreadCount}</span>
               )}
            </button>
            <Menu
               closeSignal={page}
               align="start"
               triggerClassName="button button-secondary page-filter"
               trigger={
                  <>
                     <span className={page === "" ? undefined : "mono"}>
                        {page === "" ? "All pages" : truncate(page, 32)}
                     </span>
                     <ChevronDownIcon size={14} />
                  </>
               }
            >
               <div className="menu-list" role="listbox" aria-label="Page">
                  <button
                     type="button"
                     role="option"
                     aria-selected={page === ""}
                     className="menu-item"
                     onClick={() => setPage("")}
                  >
                     <span>All pages</span>
                     {page === "" && <CheckIcon size={14} />}
                  </button>
                  {pageOptions.map(pageKey => (
                     <button
                        key={pageKey}
                        type="button"
                        role="option"
                        aria-selected={page === pageKey}
                        className="menu-item"
                        title={pageKey}
                        onClick={() => setPage(pageKey)}
                     >
                        <span className="mono">{truncate(pageKey, 48)}</span>
                        {page === pageKey && <CheckIcon size={14} />}
                     </button>
                  ))}
               </div>
            </Menu>
            <label className="search">
               <SearchIcon size={15} className="search-icon" />
               <input
                  ref={searchInput}
                  type="search"
                  className="input search-input"
                  value={search}
                  placeholder="Search squawks"
                  aria-label="Search squawks"
                  onChange={event => setSearch(event.target.value)}
                  onKeyDown={event => {
                     if (event.key === "Escape") {
                        event.currentTarget.blur()
                     }
                  }}
               />
               <kbd className="search-kbd">⌘K</kbd>
            </label>
         </div>

         {initialLoading && (
            <div className="squawk-list">
               <SkeletonRows rows={5}>
                  <Skeleton width={56} height={56} radius={6} />
                  <span className="skeleton-stack">
                     <Skeleton width="55%" height={14} />
                     <Skeleton width="35%" />
                  </span>
                  <Skeleton width={56} height={20} radius={6} />
               </SkeletonRows>
            </div>
         )}
         {emptyFiltered && (
            <EmptyState
               icon={<SearchIcon size={22} />}
               title="Nothing matches"
               hint="No loaded squawks match the page or search filter."
            />
         )}
         {emptyList && (
            <EmptyState
               icon={status === "resolved" ? <CheckIcon size={22} /> : <InboxIcon size={22} />}
               title={
                  unreadOnly
                     ? "All caught up"
                     : status === "all"
                       ? "No squawks on this site yet"
                       : status === "open"
                         ? "No open squawks"
                         : "Nothing resolved yet"
               }
               hint={
                  unreadOnly
                     ? "Nothing new since you last looked."
                     : status === "open"
                       ? "All clear. New squawks from the overlay land here."
                       : status === "resolved"
                         ? "Resolved squawks move here."
                         : "The first squawk filed on this site opens it here."
               }
            />
         )}
         {visible.length > 0 && (
            <>
               <ul className="squawk-list">
                  {visible.map(squawk => (
                     <li key={squawk.id} data-squawk-id={squawk.id}>
                        <SquawkRow
                           squawk={squawk}
                           selected={squawk.id === selectedId}
                           showPage={page === ""}
                           onSelect={() => setSelectedId(squawk.id)}
                        />
                     </li>
                  ))}
               </ul>
               <p className="keyboard-hints" aria-hidden="true">
                  <kbd>j</kbd>
                  <kbd>k</kbd> move
                  <kbd>↵</kbd> open
                  <kbd>r</kbd> resolve / reopen
                  <kbd>u</kbd> read / unread
                  <kbd>/</kbd> search
               </p>
            </>
         )}
         {squawks.error !== undefined && <ErrorNotice error={squawks.error} />}
         {squawks.loading && !initialLoading && (
            <p className="notice" role="status">
               Loading…
            </p>
         )}
         {squawks.hasMore && !squawks.loading && (
            <button
               type="button"
               className="button button-secondary load-more"
               onClick={squawks.loadMore}
            >
               Load more
            </button>
         )}
      </>
   )
}

function SquawkRow({
   squawk,
   selected,
   showPage,
   onSelect
}: {
   squawk: Squawk
   selected: boolean
   showPage: boolean
   onSelect: () => void
}) {
   const classNames = ["squawk-row"]
   if (selected) {
      classNames.push("squawk-row-selected")
   }
   if (squawk.unread) {
      classNames.push("squawk-row-unread")
   }
   return (
      <Link
         to={squawkLink(squawk.id)}
         className={classNames.join(" ")}
         aria-current={selected ? "true" : undefined}
         onMouseEnter={onSelect}
         onFocus={onSelect}
      >
         {squawk.unread && (
            <span className="unread-dot squawk-row-dot" title="Unread">
               <span className="visually-hidden">Unread: </span>
            </span>
         )}
         <ScreenshotThumbnail screenshot={squawk.screenshot} anchor={squawk.anchor} />
         <span className="squawk-summary">
            <span className="squawk-body">{truncate(markdownPreview(squawk.body), 140)}</span>
            <span className="squawk-meta">
               {squawk.working !== null && <WorkingIndicator working={squawk.working} />}
               <Author author={squawk.author} showAvatar />
               <span className="squawk-meta-dot">·</span>
               <RelativeTime value={squawk.createdAt} />
               {showPage && (
                  <span className="squawk-meta-page">
                     <span className="squawk-meta-dot">·</span>
                     <span className="mono page-key" title={squawk.page}>
                        {squawk.page}
                     </span>
                  </span>
               )}
               {squawk.commentCount > 0 && (
                  <>
                     <span className="squawk-meta-dot">·</span>
                     <span className="squawk-replies">
                        <BubbleIcon size={13} />
                        {squawk.commentCount}
                     </span>
                  </>
               )}
            </span>
         </span>
         <StatusChip status={squawk.status} dismissed={squawk.dismissed} />
         <span className="squawk-number">#{squawk.number}</span>
      </Link>
   )
}

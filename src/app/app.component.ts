import {
  Component,
  HostListener,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { CdkDragDrop, DragDropModule, moveItemInArray, transferArrayItem } from "@angular/cdk/drag-drop";
import { UnlistenFn, listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "primeng/button";
import { Toast } from "primeng/toast";

import {
  ShortcutGroup,
  ShortcutsDialogComponent
} from "./components/shortcuts-dialog.component";
import { AboutDialogComponent } from "./components/about-dialog.component";
import { AssignSessionComponent } from "./components/assign-session.component";
import { LabelEdit, LabelKind, LabelsDialogComponent } from "./components/labels-dialog.component";
import { MatrixViewComponent } from "./components/matrix-view.component";
import { TaskDetailComponent } from "./components/task-detail.component";
import { TaskAction, TaskMenuComponent } from "./components/task-menu.component";
import { FlowStatsComponent } from "./components/flow-stats.component";
import { ProgressTrendComponent } from "./components/progress-trend.component";
import { SessionLogComponent } from "./components/session-log.component";
import { TeamSyncIndicatorComponent } from "./components/team-sync-indicator.component";
import { TeamViewComponent } from "./components/team-view.component";
import { DeskLightComponent } from "./components/desk-light.component";
import { WorkingRhythmComponent } from "./components/working-rhythm.component";
import { TaskRowComponent } from "./components/task-row.component";
import { List, Plotted, Session, SessionKind, Task, TaskContext } from "./models/task.models";
import { TasksService } from "./services/tasks.service";
import { ThemeService } from "./services/theme.service";
import { UpdaterService } from "./services/updater.service";

type View = "today" | "board" | "matrix" | "flow" | "team";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    DragDropModule,
    Toast,
    Button,
    AboutDialogComponent,
    ShortcutsDialogComponent,
    AssignSessionComponent,
    LabelsDialogComponent,
    MatrixViewComponent,
    TaskDetailComponent,
    FlowStatsComponent,
    ProgressTrendComponent,
    SessionLogComponent,
    TeamSyncIndicatorComponent,
    TeamViewComponent,
    TaskMenuComponent,
    TaskRowComponent,
    WorkingRhythmComponent,
    DeskLightComponent
  ],
  templateUrl: "./app.component.html",
  styleUrls: ["./app.component.css"]
})
export class AppComponent implements OnInit, OnDestroy {
  readonly tasks = inject(TasksService);
  readonly theme = inject(ThemeService);
  readonly updater = inject(UpdaterService);

  readonly view = signal<View>("today");
  readonly aboutOpen = signal(false);
  readonly shortcutsOpen = signal(false);

  /**
   * What the keyboard does.
   *
   * The menu bar already lists the menu items with their keys beside them.
   * What is written down here is everything else: the things you can only
   * find out by being told.
   */
  readonly shortcutGroups: ShortcutGroup[] = [
    {
      title: "Views",
      shortcuts: [
        { keys: "⌘1 – ⌘4", does: "Today, Board, Flow, Team" },
        { keys: "⌘N", does: "New task" },
        { keys: "Escape", does: "Close whatever is open" }
      ]
    },
    {
      title: "Focus",
      shortcuts: [
        { keys: "⌘T", does: "Start a focus session" },
        { keys: "⌘⇧T", does: "Stop the timer" },
        { keys: "Tray icon", does: "Start, pause or end without opening the window" }
      ]
    },
    {
      title: "Capture",
      shortcuts: [
        { keys: "(project)", does: "File it under a client, e.g. (acme)" },
        { keys: "(client/code)", does: "And a project within it, e.g. (dbc/dfm)" },
        { keys: "[tag]", does: "Label it" },
        { keys: "@name", does: "Give it to a colleague" },
        { keys: "due:", does: "today, tomorrow, +3 or a date" },
        { keys: "i: e:", does: "Impact and effort, 1 to 10" }
      ]
    }
  ];
  readonly labelsOpen = signal(false);
  /** A finished focus session that landed against no task. */
  readonly unassignedSession = signal<Session | null>(null);
  /** The task the context menu is open on, and where it was opened. */
  readonly taskMenu = signal<{ task: Task; x: number; y: number } | null>(null);
  readonly appVersion = signal("0.1.0");
  readonly draft = signal("");
  /** Task shown in the detail panel, if any. */
  readonly editing = signal<Task | null>(null);
  /** Where the task being edited came from, once looked up. */
  readonly editingContext = signal<TaskContext | null>(null);
  /** The last suggestion, so it can be shown and acted on. */
  readonly suggestion = signal<Plotted | null>(null);
  /** Empty means every project. */
  readonly projectFilter = signal("");

  /** Goal options that stay achievable; a target never met means nothing. */
  readonly goalOptions = [2, 3, 4, 5, 6, 8, 10];

  /**
   * What the typed line will become, shown under the capture box.
   *
   * The Rust parser is authoritative — this only previews, and only while a
   * marker is actually being typed, so it costs nothing to be a little less
   * exhaustive than the real thing.
   */
  readonly capturePreview = computed(() => {
    let rest = this.draft().trim();
    let project: string | null = null;
    const tags: string[] = [];

    // Front of the line: project and tags, exactly as the store reads them.
    for (;;) {
      const match = /^(?:\(([^\s()[\]]+)\)|\[([^\s()[\]]+)\])\s*/.exec(rest);
      if (!match) {
        break;
      }
      if (match[1] !== undefined) {
        if (project) {
          break;
        }
        project = match[1];
      } else {
        tags.push(match[2]);
      }
      rest = rest.slice(match[0].length);
    }

    // Back of the line: owner and due date, rightmost first.
    let owner: string | null = null;
    let due: string | null = null;
    let impact: number | null = null;
    let effort: number | null = null;
    const score = (raw: string): number | null => {
      const n = Number(raw);
      return Number.isInteger(n) && n >= 1 && n <= 10 ? n : null;
    };

    for (;;) {
      const trailing =
        /(?:^|\s)(?:@([^\s@]+)|due:(\d{4}-\d{2}-\d{2}|today|tomorrow|\+\d{1,4})|(?:impact|i):(\d{1,2})|(?:effort|e):(\d{1,2}))$/i.exec(
          rest
        );
      if (!trailing) {
        break;
      }
      const [whole, who, when, imp, eff] = trailing;
      if (who !== undefined) {
        if (owner) break;
        owner = who;
      } else if (when !== undefined) {
        if (due) break;
        due = when;
      } else if (imp !== undefined) {
        const value = score(imp);
        if (value === null || impact) break;
        impact = value;
      } else {
        const value = score(eff!);
        if (value === null || effort) break;
        effort = value;
      }
      rest = rest.slice(0, rest.length - whole.length).trimEnd();
    }

    const title = rest.trim();
    // Markers with nothing left over are kept as the title, as the store does.
    if (!title || (!project && !tags.length && !owner && !due && !impact && !effort)) {
      return null;
    }
    return { title, project, tags, owner, due, impact, effort };
  });

  /** Today, narrowed to the chosen project. */
  readonly visibleToday = computed(() => {
    const project = this.projectFilter();
    const entries = this.tasks.today();
    return project ? entries.filter((entry) => entry.project === project) : entries;
  });

  /** The matrix, narrowed to the chosen project. */
  readonly visibleMatrix = computed(() => {
    const project = this.projectFilter();
    const plotted = this.tasks.matrix();
    return project ? plotted.filter((entry) => entry.project === project) : plotted;
  });

  private menuUnlisten: UnlistenFn | null = null;
  private finishedUnlisten: UnlistenFn | null = null;
  private unassignedUnlisten: UnlistenFn | null = null;
  private tasksSyncUnlisten: UnlistenFn | null = null;

  /** The time on the in-app timer bar, as `24:31`.
   *
   * A meeting counts up, because there is nothing to count down to — so it
   * shows how long you have been in it rather than a countdown stuck at zero.
   */
  readonly clock = computed(() => {
    const timer = this.tasks.timer();
    if (!timer) {
      return "";
    }
    const seconds =
      timer.kind === "meeting" ? timer.elapsedSeconds : timer.remainingSeconds;
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  });

  timerIcon(kind: SessionKind): string {
    if (kind === "break") {
      return "pi-pause-circle";
    }
    return kind === "meeting" ? "pi-users" : "pi-play-circle";
  }

  timerLabel(kind: SessionKind): string {
    if (kind === "break") {
      return "Break";
    }
    return kind === "meeting" ? "In a meeting" : "Focus";
  }

  /**
   * Start an open-ended meeting.
   *
   * Without a task when started from the toolbar — most meetings are not about
   * one thing, and guessing would attribute an hour to work you may not have
   * discussed. If it turns out to have been about something, you are asked
   * when it ends.
   */
  async startMeeting(taskId?: string): Promise<void> {
    await this.tasks.startTimer(taskId, undefined, false, "meeting");
  }

  readonly focusToday = computed(() => {
    const minutes = Math.round(this.tasks.focusSecondsToday() / 60);
    if (minutes < 60) {
      return `${minutes}m`;
    }
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  });

  async ngOnInit(): Promise<void> {
    await this.tasks.load();
    await this.tasks.watchTimer();
    void this.connectMenu();
    void this.loadVersion();

    void this.tasks.loadSessions();
    void this.tasks.loadTeam();
    void this.tasks.loadSyncState();
    // Work finished while the app was closed is still news the first time it
    // is opened. Deferred so the window is up before anything appears over it.
    setTimeout(() => void this.announceCompletions(), 2500);

    this.finishedUnlisten = await listen("timer-finished", () => {
      void this.tasks.load();
      void this.tasks.loadSessions();
    }).catch(() => null as unknown as UnlistenFn);

    // Rust raises the window before emitting this, so the question arrives on
    // screen rather than behind whatever the user moved on to.
    // The background sync is how a colleague's work usually arrives — pressing
    // Sync now is the exception. Without this the notification only ever fired
    // for someone who happened to sync by hand.
    this.tasksSyncUnlisten = await listen("tasks-sync", () => {
      void this.tasks.loadTeam();
      void this.tasks.loadSyncState();
      void this.announceCompletions();
    }).catch(() => null as unknown as UnlistenFn);

    this.unassignedUnlisten = await listen<Session>("session-unassigned", (event) => {
      void this.tasks.load();
      void this.tasks.loadSessions();
      this.unassignedSession.set(event.payload);
    }).catch(() => null as unknown as UnlistenFn);

    // Delay so the shell has rendered before a toast can appear.
    setTimeout(() => void this.updater.checkForUpdates(), 3000);
  }

  ngOnDestroy(): void {
    this.tasks.stopWatching();
    this.menuUnlisten?.();
    this.finishedUnlisten?.();
    this.unassignedUnlisten?.();
    this.tasksSyncUnlisten?.();
  }

  private async loadVersion(): Promise<void> {
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      this.appVersion.set(await getVersion());
    } catch {
      // Running outside the desktop shell.
    }
  }

  installUpdate(message: { data?: unknown }): void {
    void this.updater.installUpdate(message.data);
  }

  // -------------------------------------------------------------------------
  // capture
  // -------------------------------------------------------------------------

  /**
   * Add whatever is in the box.
   *
   * No validation beyond "not empty", no fields, no dialog — the entire point
   * is that a thought can be recorded before it is gone.
   */
  async capture(): Promise<void> {
    const title = this.draft().trim();
    if (!title) {
      return;
    }
    // Cleared first so typing can continue while the write happens.
    this.draft.set("");
    await this.tasks.addTask(title, this.captureListId());
  }

  /** On the board, capture into the visible board's first list. */
  private captureListId(): string | undefined {
    if (this.view() !== "board") {
      return undefined;
    }
    const board = this.tasks.activeBoard();
    return board?.lists.slice().sort((a, b) => a.order - b.order)[0]?.id;
  }

  async toggleDone(task: Task, done: boolean): Promise<void> {
    await this.tasks.setDone(task.id, done);
  }

  async remove(task: Task): Promise<void> {
    await this.tasks.deleteTask(task.id);
  }

  /** Star a task onto Today without giving it a due date. */
  async toggleToday(task: Task): Promise<void> {
    await this.tasks.updateTask(task.id, { today: !task.today });
  }

  open(task: Task): void {
    this.editing.set(task);
    // Cleared first: the previous task's context lingering under a new one
    // would be worse than a moment with none.
    this.editingContext.set(null);
    if (task.origin) {
      void this.tasks.taskContext(task.origin).then((context) => {
        // The panel may have moved on while the note was being read.
        if (this.editing()?.id === task.id) {
          this.editingContext.set(context);
        }
      });
    }
  }

  /** Re-read the edited task so the panel shows what was actually stored. */
  private refreshEditing(): void {
    const current = this.editing();
    if (!current) {
      return;
    }
    const updated = this.tasks.tasks().find((task) => task.id === current.id);
    this.editing.set(updated ?? null);
  }

  async applyEdit(patch: Record<string, unknown>): Promise<void> {
    const task = this.editing();
    if (task) {
      await this.tasks.updateTask(task.id, patch);
      this.refreshEditing();
    }
  }

  async applyScore(scores: { impact: number | null; effort: number | null }): Promise<void> {
    const task = this.editing();
    if (task) {
      await this.tasks.scoreTask(task.id, scores.impact, scores.effort);
      this.refreshEditing();
    }
  }

  async deleteEditing(): Promise<void> {
    const task = this.editing();
    if (task) {
      this.editing.set(null);
      await this.tasks.deleteTask(task.id);
    }
  }

  /**
   * Hand back something worth doing. Low energy asks for the cheapest thing
   * that still pays rather than the most valuable.
   */
  async suggest(lowEnergy: boolean): Promise<void> {
    const picked = await this.tasks.suggest(lowEnergy);
    this.suggestion.set(picked);
    if (picked) {
      this.view.set("flow");
    }
  }

  async startSuggested(): Promise<void> {
    const picked = this.suggestion();
    if (picked) {
      await this.tasks.startTimer(picked.id);
    }
  }

  // -------------------------------------------------------------------------
  // timer
  // -------------------------------------------------------------------------

  isRunningFor(task: Task): boolean {
    const timer = this.tasks.timer();
    return !!timer?.running && timer.taskId === task.id;
  }

  async toggleTimerFor(task: Task): Promise<void> {
    if (this.isRunningFor(task)) {
      await this.tasks.stopTimer();
    } else {
      await this.tasks.startTimer(task.id);
    }
  }

  async startBreak(): Promise<void> {
    await this.tasks.startTimer(undefined, undefined, true);
  }

  async stopTimer(): Promise<void> {
    await this.tasks.stopTimer();
  }

  // -------------------------------------------------------------------------
  // board
  // -------------------------------------------------------------------------

  sortedLists(): List[] {
    return (this.tasks.activeBoard()?.lists ?? []).slice().sort((a, b) => a.order - b.order);
  }

  tasksIn(listId: string): Task[] {
    return this.tasks.byList()[listId] ?? [];
  }

  /**
   * The cards actually drawn in a column.
   *
   * With no filter this hands back the stored array itself, which is what lets
   * a dragged card settle in place instead of snapping back while the write
   * happens. Filtering necessarily produces a new array, so that trick is lost
   * — see `storedIndex` for how the drop position survives it.
   */
  visibleTasksIn(listId: string): Task[] {
    const project = this.projectFilter();
    const tasks = this.tasksIn(listId);
    return project ? tasks.filter((task) => task.project === project) : tasks;
  }

  /** Ids of every list, so cdkDropList knows what it can exchange with. */
  listIds(): string[] {
    return this.sortedLists().map((list) => list.id);
  }

  async onDrop(event: CdkDragDrop<Task[]>, listId: string): Promise<void> {
    const task = event.item.data as Task;
    if (event.previousContainer === event.container) {
      moveItemInArray(event.container.data, event.previousIndex, event.currentIndex);
    } else {
      transferArrayItem(
        event.previousContainer.data,
        event.container.data,
        event.previousIndex,
        event.currentIndex
      );
    }
    // The local arrays are moved first so the card does not visibly snap back
    // while the write happens; the reload afterwards is the authority.
    await this.tasks.moveTask(task.id, listId, this.storedIndex(listId, event.currentIndex, task.id));
  }

  /**
   * Translate a drop position in a filtered column to a position in the column.
   *
   * Dropping between two cards of one project must not send the task to that
   * index of the whole list — with a filter on, the third visible card can be
   * the twentieth stored one. The task lands immediately before whichever card
   * it was dropped above, or at the end if it was dropped past the last.
   */
  private storedIndex(listId: string, droppedAt: number, movingId: string): number {
    const project = this.projectFilter();
    if (!project) {
      return droppedAt;
    }
    // Untouched by the drag: filtering hands cdkDropList a throwaway array, so
    // the stored order is still exactly as it was before the drop.
    const others = this.tasksIn(listId).filter((task) => task.id !== movingId);
    const neighbour = others.filter((task) => task.project === project)[droppedAt];
    return neighbour ? others.indexOf(neighbour) : others.length;
  }

  selectBoard(boardId: string): void {
    const board = this.tasks.boards().find((candidate) => candidate.id === boardId);
    if (board) {
      this.tasks.activeBoard.set(board);
    }
  }

  /**
   * Create a board and switch to it.
   *
   * Making one and leaving the user on the old board was the bug here: boards
   * existed but were unreachable.
   */
  async newBoard(): Promise<void> {
    const created = await this.tasks.addBoard(`Board ${this.tasks.boards().length + 1}`);
    if (created) {
      this.selectBoard(created.id);
      this.view.set("board");
    }
  }

  async addList(): Promise<void> {
    const board = this.tasks.activeBoard();
    if (!board) {
      return;
    }
    const name = `List ${board.lists.length + 1}`;
    await this.tasks.addList(board.id, name);
  }

  /**
   * The lists this board has to keep.
   *
   * The same rule the store enforces: the lowest-ordered list carrying each
   * status is where a task of that status goes, so those three stay and
   * anything added beyond them can go. This copy only decides whether to
   * offer the control - the store is still the one that refuses, and says
   * which list, if the two ever disagree.
   */
  protected readonly keptLists = computed<Set<string>>(() => {
    const board = this.tasks.activeBoard();
    const kept = new Set<string>();
    if (!board) {
      return kept;
    }
    for (const status of ["todo", "doing", "done"] as const) {
      const anchor = board.lists
        .filter((list) => list.status === status)
        .sort((a, b) => a.order - b.order)[0];
      if (anchor) {
        kept.add(anchor.id);
      }
    }
    return kept;
  });

  /**
   * Remove a list. Nothing is deleted - whatever was in it moves to the list
   * its own status belongs to - so this does not ask first.
   */
  async removeList(list: List, event: Event): Promise<void> {
    event.stopPropagation();
    const moved = await this.tasks.removeList(list.id);
    if (moved) {
      this.listNotice.set(
        `${list.name} removed. ${moved} ${moved === 1 ? "task" : "tasks"} moved to the list its status belongs to.`
      );
    }
  }

  /** A line about the last list removal, so a silent move does not look like a loss. */
  protected readonly listNotice = signal<string | null>(null);

  /**
   * Remove the board on screen, with whatever is on it.
   *
   * Asked for only when it would actually destroy something: an empty board
   * is a click to undo by making another, and a board with tasks on it is
   * not. The store refuses to remove the last one.
   */
  async removeBoard(): Promise<void> {
    const board = this.tasks.activeBoard();
    if (!board) {
      return;
    }
    const lists = new Set(board.lists.map((list) => list.id));
    const count = this.tasks.tasks().filter((task) => lists.has(task.list_id)).length;

    if (count > 0) {
      const { confirm } = await import("@tauri-apps/plugin-dialog");
      const ok = await confirm(
        `${count} ${count === 1 ? "task" : "tasks"} on ${board.name} will be deleted with it. This cannot be undone.`,
        { title: `Remove ${board.name}?`, kind: "warning", okLabel: "Remove" }
      );
      if (!ok) {
        return;
      }
    }

    const removed = await this.tasks.removeBoard(board.id);
    if (removed !== null) {
      const next = this.tasks.boards()[0];
      if (next) {
        this.selectBoard(next.id);
      }
    }
  }

  // -------------------------------------------------------------------------
  // chrome
  // -------------------------------------------------------------------------

  private async connectMenu(): Promise<void> {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    try {
      this.menuUnlisten = await listen<string>("menu-action", (event) => {
        void this.runMenuAction(event.payload);
      });
    } catch {
      // Without the native menu the in-app controls still work.
    }
  }

  private async runMenuAction(action: string): Promise<void> {
    switch (action) {
      case "new-task":
        this.focusCapture();
        break;
      case "new-board":
        await this.newBoard();
        break;
      case "view-today":
        this.view.set("today");
        break;
      case "view-board":
        this.view.set("board");
        break;
      case "view-matrix":
        this.view.set("matrix");
        break;
      case "view-flow":
        this.view.set("flow");
        break;
      case "view-team":
        void this.showTeam();
        break;
      case "choose-team-folder":
        void this.chooseTeamFolder();
        break;
      case "manage-labels":
        this.labelsOpen.set(true);
        break;
      case "toggle-theme":
        this.theme.cycle();
        break;
      case "timer-start":
        // No task: a session started from the menu is not evidence about which
        // task it is for. It gets asked about when it ends, or attributed
        // later from the recorded time on Flow.
        await this.tasks.startTimer();
        break;
      case "timer-break":
        await this.startBreak();
        break;
      case "timer-stop":
        await this.stopTimer();
        break;
      case "about":
        this.aboutOpen.set(true);
        break;
      case "check-updates":
        await this.updater.manualCheck();
        break;
      case "website":
        await openUrl("https://intentiosoftware.com").catch(() => undefined);
        break;
      default:
        break;
    }
  }

  /** Keyed by id so completing a task does not re-render the whole list. */
  trackTask(_: number, task: Task): string {
    return task.id;
  }

  /** Whether anything is open over the main window. */
  private modalOpen(): boolean {
    return Boolean(
      this.unassignedSession() ||
        this.editing() ||
        this.labelsOpen() ||
        this.aboutOpen() ||
        this.shortcutsOpen() ||
        this.taskMenu()
    );
  }

  focusCapture(): void {
    const input = document.getElementById("capture") as HTMLInputElement | null;
    input?.focus();
  }

  @HostListener("window:keydown", ["$event"])
  onKey(event: KeyboardEvent): void {
    if (event.key === "Escape" && this.taskMenu()) {
      event.preventDefault();
      this.taskMenu.set(null);
      return;
    }
    if (event.key === "Escape" && this.labelsOpen()) {
      event.preventDefault();
      this.labelsOpen.set(false);
      return;
    }
    if (event.key === "Escape" && this.aboutOpen()) {
      event.preventDefault();
      this.aboutOpen.set(false);
      return;
    }
    // A bare keystroke should land in the capture box, so a thought can be
    // typed without reaching for the mouse first. Not while something is open
    // over the top of it, though: a dialog that loses focus for any reason
    // would otherwise have the next letter typed into the box behind it, and
    // the cursor would follow the letter.
    if (this.modalOpen()) {
      return;
    }
    const typing = (event.target as HTMLElement | null)?.closest("input, textarea");
    if (!typing && !event.metaKey && !event.ctrlKey && event.key.length === 1) {
      this.focusCapture();
    }
  }

  /** Rename a project or tag everywhere it is used, merging duplicates. */
  async renameLabel(edit: LabelEdit): Promise<void> {
    if (edit.kind === "projects") {
      await this.tasks.renameProject(edit.from, edit.to);
      // The filter holds a name, not an id, so it has to follow the rename.
      if (this.projectFilter() === edit.from) {
        this.projectFilter.set(edit.to);
      }
    } else {
      await this.tasks.renameTag(edit.from, edit.to);
    }
  }

  /** Clear a project or tag from every task that carries it. */
  async removeLabel(target: { kind: LabelKind; name: string }): Promise<void> {
    if (target.kind === "projects") {
      await this.tasks.deleteProject(target.name);
      if (this.projectFilter() === target.name) {
        this.projectFilter.set("");
      }
    } else {
      await this.tasks.deleteTag(target.name);
    }
  }

  /** Open the context menu against a task, at the cursor. */
  openTaskMenu(task: Task, event: MouseEvent): void {
    this.taskMenu.set({ task, x: event.clientX, y: event.clientY });
  }

  async runTaskAction(action: TaskAction): Promise<void> {
    const open = this.taskMenu();
    if (!open) {
      return;
    }
    // Close first: every branch below is either instant or awaits the store,
    // and a menu left hanging over a task that has just been deleted is worse
    // than one that closes a fraction early.
    this.taskMenu.set(null);
    const task = open.task;

    switch (action) {
      case "open":
        this.open(task);
        break;
      case "done":
        await this.toggleDone(task, true);
        break;
      case "reopen":
        await this.toggleDone(task, false);
        break;
      case "today":
        await this.toggleToday(task);
        break;
      case "timer":
        await this.toggleTimerFor(task);
        break;
      case "meeting":
        await this.tasks.startTimer(task.id, undefined, false, "meeting");
        break;
      case "delete":
        // The detail panel may be showing the task that is about to go.
        if (this.editing()?.id === task.id) {
          this.editing.set(null);
        }
        await this.remove(task);
        break;
    }
  }

  async assignUnassigned(taskId: string): Promise<void> {
    const session = this.unassignedSession();
    this.unassignedSession.set(null);
    if (session) {
      await this.tasks.assignSession(session.id, taskId);
    }
  }

  /**
   * Make a task from what was typed, and put this time on it.
   *
   * The common case for a meeting: the thing you discussed is not a task yet,
   * and the moment you are most able to name it is the moment it ended. Before
   * this the choice was an existing task or nothing, which quietly taught
   * people to leave meetings unattributed.
   *
   * The line goes through the ordinary capture, so `(dbc) revise the quote
   * due:friday` works here exactly as it does in the bar at the top.
   */
  async createFromSession(line: string): Promise<void> {
    const session = this.unassignedSession();
    this.unassignedSession.set(null);
    if (!session) {
      return;
    }
    const task = await this.tasks.addTask(line);
    if (task) {
      await this.tasks.assignSession(session.id, task.id);
    }
    // If the task could not be made, the session stays unattributed rather
    // than vanishing: the time was real either way.
  }

  /** Leave it as unattributed time, which is a real answer rather than a dodge. */
  dismissUnassigned(): void {
    this.unassignedSession.set(null);
  }

  async toggleTimerPause(): Promise<void> {
    const timer = this.tasks.timer();
    if (!timer?.running) {
      return;
    }
    if (timer.paused) {
      await this.tasks.resumeTimer();
    } else {
      await this.tasks.pauseTimer();
    }
  }

  async reassignSession(change: { sessionId: string; taskId: string | null }): Promise<void> {
    await this.tasks.assignSession(change.sessionId, change.taskId);
  }

  async removeSession(sessionId: string): Promise<void> {
    await this.tasks.deleteSession(sessionId);
  }

  // ---------------------------------------------------------------------------
  // team
  // ---------------------------------------------------------------------------

  readonly syncingTasks = signal(false);
  readonly teamSyncMessage = signal<string | null>(null);
  /** The last reason a sync stopped, shown on the status bar indicator. */
  readonly teamSyncBlocked = signal<string | null>(null);

  async showTeam(): Promise<void> {
    await this.tasks.loadTeam();
    await this.tasks.loadSyncState();
    this.view.set("team");
  }

  async changeSync(change: { enabled: boolean; intervalSeconds?: number }): Promise<void> {
    await this.tasks.setSync(change.enabled, change.intervalSeconds);
    // Turning it on should do something at once; waiting three minutes to find
    // out whether it works is not reassuring.
    if (change.enabled && change.intervalSeconds === undefined) {
      await this.syncTeam();
    }
  }

  async assignToMember(change: { member: string; line: string }): Promise<void> {
    await this.tasks.assignTo(change.member, change.line);
  }

  /**
   * Tell me when a colleague finishes something.
   *
   * Checked after a sync, because that is when their work actually arrives —
   * polling on a timer would find nothing between syncs and then everything
   * at once anyway.
   */
  private async announceCompletions(): Promise<void> {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const done = await invoke<{ who: string; title: string; mine: boolean }[]>(
        "colleague_completions"
      );
      if (!done.length) {
        return;
      }
      const { isPermissionGranted, sendNotification } = await import(
        "@tauri-apps/plugin-notification"
      );
      // Never ask here. A permission prompt makes sense when someone pressed a
      // button asking for one, not arriving unexplained because a colleague
      // happened to tick something off. Turning them on lives in the sync panel.
      if (!(await isPermissionGranted())) {
        return;
      }

      // A handful at once is news; twenty is an interruption. Past three, say
      // how many rather than listing them.
      for (const task of done.slice(0, 3)) {
        sendNotification({
          title: `${task.who} finished something`,
          body: task.mine ? `${task.title} — you asked for this one` : task.title
        });
      }
      if (done.length > 3) {
        sendNotification({
          title: "More finished",
          body: `${done.length - 3} other tasks were completed. Open the Team tab to see them.`
        });
      }
    } catch {
      // Notifications are a courtesy. Never fail a sync over one.
    }
  }

  async syncTeam(): Promise<void> {
    this.syncingTasks.set(true);
    try {
      this.teamSyncBlocked.set(await this.tasks.syncTasks());
      await this.announceCompletions();
    } finally {
      this.syncingTasks.set(false);
    }
  }

  /**
   * Point the app at a folder inside a shared team repository.
   *
   * Takes effect on restart: the store is opened once at launch and handed to
   * everything, so swapping it underneath a running app would leave half of it
   * looking at the old one.
   */
  async chooseTeamFolder(): Promise<void> {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const chosen = await open({ directory: true, multiple: false, title: "Choose your folder in the team repository" });
    if (typeof chosen !== "string") {
      return;
    }
    await this.tasks.chooseStoreRoot(chosen);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const written = await invoke<string[]>("prepare_team_folder");
      this.teamSyncMessage.set(
        written.length
          ? `Store set to ${chosen}. Added ${written.join(" and ")}. Restart to use it.`
          : `Store set to ${chosen}. Restart to use it.`
      );
    } catch {
      this.teamSyncMessage.set(`Store set to ${chosen}. Restart to use it.`);
    }
    this.view.set("team");
  }

}

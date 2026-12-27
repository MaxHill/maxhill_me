import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { repeat } from "lit-html/directives/repeat.js";
import { getDB, type DB, type Habit, type HabitWithCheckins } from "../db";
import {
  addDays,
  countByDate,
  countInWeek,
  parseDate,
  today,
  weekDays,
  weekStart,
  weekStreak,
} from "../week";
import { page } from "../parts/page";
import { habitForm, type HabitInput } from "../parts/habit-form";
import { habitRow } from "../parts/habit-row";
import { celebrate } from "../parts/celebrate";
import { undoToast } from "../parts/undo-toast";
import { goTo, PageCommands } from "../page-commands";

const TOAST_MS = 4_000;
/** Spacing for a habit moved to either end of the list. */
const POSITION_STEP = 1_000;

function sortKey(habit: Habit): number {
  return habit.position ?? Date.parse(habit.createdAt);
}
const weekLabel = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/**
 * Every habit with the days of one week to register.
 * Route: /
 */
export class MHabitsPage extends MElement {
  static tagName = "m-habits-page";

  private db!: DB;
  private unsubscribe: (() => void) | undefined;
  /** Each habit with its registrations, oldest first. */
  private habits: HabitWithCheckins[] = [];
  /** 0 is the current week, -1 the one before. */
  private weekOffset = 0;
  private toast: { message: string; onUndo: () => void } | undefined;
  private toastTimer: number | undefined;
  private dialog = createRef<HTMLDialogElement>();
  private commands = new PageCommands();

  async connectedCallback() {
    this.db = await getDB();
    if (!this.isConnected) {
      return;
    }
    this.unsubscribe = this.db.subscribe(() => void this.load());
    await this.load();
  }

  disconnectedCallback() {
    this.commands.clear();
    this.unsubscribe?.();
    clearTimeout(this.toastTimer);
  }

  private async load() {
    const habits: HabitWithCheckins[] = [];
    const rows = this.db.table("habits").include("checkins").index("byCreatedAt").query();
    for await (const habit of rows) {
      habit.checkins.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
      habits.push(habit);
    }
    this.habits = habits.sort((a, b) => sortKey(a) - sortKey(b));
    this.render();
  }

  private dates(habit: HabitWithCheckins): string[] {
    return habit.checkins.map((checkin) => checkin.date);
  }

  private register = async (habit: HabitWithCheckins, date: string, button?: HTMLElement) => {
    const before = countInWeek(this.dates(habit), weekStart(date));
    const goalMet = before < habit.timesPerWeek && before + 1 >= habit.timesPerWeek;
    if (button) {
      celebrate(button, { step: before + 1, goalMet });
    }
    const key = crypto.randomUUID();
    await this.db.table("checkins").set(key, {
      habitId: habit._key,
      date,
      createdAt: new Date().toISOString(),
    });
    this.showToast(
      goalMet
        ? `${habit.name}: weekly goal met!`
        : `${habit.name}: ${before + 1}/${habit.timesPerWeek}`,
      () => void this.db.table("checkins").delete(key),
    );
  };

  /** Remove the latest registration of `habit` on `date`. */
  private unregister = async (habit: HabitWithCheckins, date: string) => {
    const latest = habit.checkins
      .filter((checkin) => checkin.date === date)
      .at(-1);
    if (latest) {
      await this.db.table("checkins").delete(latest._key);
    }
  };

  /**
   * Move `habit` by `offset` places. Only its own position changes, to a
   * number between its new neighbours, so moves on two devices never conflict.
   */
  private move = (habit: HabitWithCheckins, offset: number) => {
    const others = this.habits.filter((other) => other !== habit);
    const index = Math.max(0, Math.min(others.length, this.habits.indexOf(habit) + offset));
    const before = others[index - 1];
    const after = others[index];
    const position = before && after ? (sortKey(before) + sortKey(after)) / 2
      : before ? sortKey(before) + POSITION_STEP
      : after ? sortKey(after) - POSITION_STEP
      : sortKey(habit);
    habit.position = position;
    others.splice(index, 0, habit);
    this.habits = others;
    // Re-inserting the moved row blurs its handle; keep keyboard moves going.
    const handleFocused = document.activeElement?.classList.contains("drag-handle");
    this.render();
    if (handleFocused) {
      this.querySelector<HTMLElement>(`[data-habit="${habit._key}"] .drag-handle`)?.focus();
    }
    void this.db.table("habits").set(habit._key, { position });
  };

  private showToast(message: string, undo: () => void) {
    clearTimeout(this.toastTimer);
    this.toast = { message, onUndo: () => { undo(); this.hideToast(); } };
    this.toastTimer = window.setTimeout(() => this.hideToast(), TOAST_MS);
    this.render();
  }

  private hideToast() {
    clearTimeout(this.toastTimer);
    this.toast = undefined;
    this.render();
  }

  private create = async ({ name, timesPerWeek }: HabitInput) => {
    const _key = crypto.randomUUID();
    await this.db.table("habits").set(_key, {
      name,
      timesPerWeek,
      createdAt: new Date().toISOString(),
      position: Math.max(Date.now(), ...this.habits.map((habit) => sortKey(habit) + POSITION_STEP)),
    });
    this.dialog.value?.close();
  };

  private openDialog = () => {
    this.dialog.value?.querySelector("form")?.reset();
    this.dialog.value?.showModal();
  };

  private showWeek(offset: number) {
    this.weekOffset = offset;
    this.render();
  }

  private renderWeekNavigation(start: string) {
    const label =
      this.weekOffset === 0 ? "This week" : `Week of ${weekLabel.format(parseDate(start))}`;
    return html`
      <div class="week-navigation">
        <button type="button" class="icon-button week-arrow" aria-label="Previous week"
          @click=${() => this.showWeek(this.weekOffset - 1)}>‹</button>
        <button type="button" class="week-label" ?disabled=${this.weekOffset === 0}
          @click=${() => this.showWeek(0)}>${label}</button>
        <button type="button" class="icon-button week-arrow" aria-label="Next week"
          ?disabled=${this.weekOffset === 0}
          @click=${() => this.showWeek(this.weekOffset + 1)}>›</button>
      </div>
    `;
  }

  /** Days of the week on screen. */
  private shownDays() {
    return weekDays(addDays(weekStart(today()), this.weekOffset * 7));
  }

  /** For the hero: the share of habits done on each shown day; -1 for days to come. */
  private dayShares() {
    const currentDate = today();
    const counts = this.habits.map((habit) => countByDate(this.dates(habit)));
    return this.shownDays().map((date) =>
      date > currentDate
        ? -1
        : counts.filter((byDate) => (byDate.get(date) ?? 0) > 0).length /
          Math.max(1, counts.length));
  }

  private renderHabits() {
    const currentDate = today();
    const days = this.shownDays();
    const start = days[0]!;
    if (this.habits.length === 0) {
      return html`
        <m-empty-state title="$ streaks --list"
          message="No habits yet. Add one and choose how many times a week to do it.">
          <button slot="action" type="button" class="button"
            @click=${this.openDialog}>New habit</button>
        </m-empty-state>
      `;
    }
    return html`
      ${this.renderWeekNavigation(start)}
      <m-reorder-list><ul class="habit-list">
        ${repeat(this.habits, (habit) => habit._key, (habit, index) => {
          const dates = this.dates(habit);
          return habitRow({
            habit,
            number: index + 1,
            days,
            counts: countByDate(dates),
            today: currentDate,
            count: countInWeek(dates, start),
            streak: weekStreak(dates, habit.timesPerWeek, currentDate),
            onAdd: (date, button) => void this.register(habit, date, button),
            onRemove: (date) => void this.unregister(habit, date),
            onMove: (offset) => this.move(habit, offset),
          });
        })}
      </ul></m-reorder-list>
    `;
  }

  private setCommands() {
    const currentDate = today();
    this.commands.set([
      { id: "new-habit", label: "New habit", group: "Habits", keywords: "add create",
        run: this.openDialog },
      ...this.habits.flatMap((habit) => [
        { id: `today-${habit._key}`, group: "Today", keywords: "register done check",
          label: `Add ${habit.name} today`,
          run: () => void this.register(habit, currentDate, this.querySelector<HTMLElement>(
            `[data-habit="${habit._key}"] .day[data-today]`) ?? undefined) },
        { id: `open-${habit._key}`, group: "Habits", keywords: "history settings",
          label: `Open ${habit.name}`, run: () => goTo(`/habits/${habit._key}`) },
        { id: `up-${habit._key}`, group: "Order", keywords: "reorder sort",
          label: `Move ${habit.name} up`, run: () => this.move(habit, -1) },
        { id: `down-${habit._key}`, group: "Order", keywords: "reorder sort",
          label: `Move ${habit.name} down`, run: () => this.move(habit, 1) },
      ]),
      { id: "previous-week", label: "Previous week", group: "Week", keywords: "back earlier",
        run: () => this.showWeek(this.weekOffset - 1) },
      ...(this.weekOffset < 0
        ? [{ id: "this-week", label: "This week", group: "Week", keywords: "today current",
          run: () => this.showWeek(0) }]
        : []),
    ]);
  }

  private render() {
    this.setCommands();
    const form = habitForm({
      submitLabel: "Add habit",
      onSubmit: (input) => void this.create(input),
      onCancel: () => this.dialog.value?.close(),
    });
    render(
      page({
        title: "Habits",
        label: "$ streaks --week",
        bars: this.dayShares(),
        actions: html`<button type="button" class="button"
          @click=${this.openDialog}>New habit</button>`,
        content: html`
          ${this.renderHabits()}
          <dialog ${reference(this.dialog)} class="dialog">
            <h2>New habit</h2>
            ${form}
          </dialog>
          ${undoToast(this.toast)}
        `,
      }),
      this,
    );
  }
}

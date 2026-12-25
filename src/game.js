// Shared game state of the logged-in player (current city of the party, tickets, reachable cities) and the move action.
import { api, ApiError } from './api.js';

const subs = new Set();
export const game = {
  state: null,
  ticketMode: false,                // the ticket button is on: reachable cities show a silver ball and can be clicked
  modeSubs: new Set(),
  onMode(f) { this.modeSubs.add(f); },
  setTicketMode(on) { if (on !== this.ticketMode) { this.ticketMode = on; this.modeSubs.forEach((f) => f(on)); } },
  onChange(f) { subs.add(f); },
  set(s) { this.state = s; subs.forEach((f) => f(s)); },
  async refresh() {
    if (!api.loggedIn) return null;
    const s = await api.state();
    this.set(s);
    return s;
  },
  // spends a ticket to move the party to a connected city; resolves with the new state
  async move(cityId) {
    const ev = await api.nextEvent();
    if (!ev) throw new ApiError(0, 'No event is planned yet');
    if (new Date(ev.tickets_valid_until) <= Date.now()) throw new ApiError(400, 'Voting is finished, the party stays where it is');
    const s = await api.move(ev.id, cityId);
    this.set(s);
    return s;
  },
};
setInterval(() => game.refresh().catch(() => {}), 30000);

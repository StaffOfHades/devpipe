import type { Forge, ForgeIssue } from "../forge/forge.js";
import type { Tracker, TrackerTicket } from "./tracker.js";

// A forge's own issues as the tracker: title and body only, no workflow and no typed links.
// Bitbucket is exactly this (its Issues product is gone — 410 since 2026-08-20 — so the path is
// kept as it was); GitHub and GitLab extend it with the context around the ticket.
export class ForgeIssueTracker implements Tracker {
  constructor(private readonly forge: Forge) {}

  get trackerType() {
    return this.forge.forgeName;
  }

  private ticketOf(forgeIssue: ForgeIssue): TrackerTicket {
    return {
      trackerType: forgeIssue.forgeName,
      ticketReference: forgeIssue.issueReference,
      url: forgeIssue.url,
      title: forgeIssue.title,
      body: forgeIssue.body,
    };
  }

  fetchTicket(ticketReference: string): TrackerTicket {
    return this.ticketOf(this.forge.fetchIssue(ticketReference));
  }

  createTicket(title: string, body: string): TrackerTicket {
    return this.ticketOf(this.forge.createIssue(title, body));
  }

  commentOnTicket(ticketReference: string, commentBody: string): void {
    this.forge.commentOnIssue(ticketReference, commentBody);
  }

  transitionTicket(_ticketReference: string, transitionName: string): boolean {
    console.log(`ticket: ${this.trackerType} has no workflow transitions — skipping "${transitionName}"`);
    return false;
  }

  linkTickets(_ticketReference: string, _relatedTicketReference: string): void {}
}

// Stand-in implementations of the Forge and Tracker contracts for tests of the code that uses
// them: everything lives in memory and every call is kept. The real implementations have their
// own tests (forge.test.mjs, tracker.test.mjs, ticketContext*.test.mjs).

export class InMemoryForge {
  forgeName = "github";
  calls = [];
  mergeRequestUrlByBranch = new Map();
  mergeRequestStatus = { state: "open" };
  appliesFormalReviews = true;

  fetchIssue(issueReference) {
    this.calls.push(["fetchIssue", issueReference]);
    return {
      forgeName: this.forgeName,
      issueReference: `#${issueReference}`,
      url: `memory://issues/${issueReference}`,
      title: `Issue ${issueReference}`,
      body: "",
    };
  }

  createIssue(title, body) {
    this.calls.push(["createIssue", title, body]);
    return { forgeName: this.forgeName, issueReference: "#1", url: "memory://issues/1", title, body };
  }

  commentOnIssue(issueReference, commentBody) {
    this.calls.push(["commentOnIssue", issueReference, commentBody]);
  }

  fetchMergeRequest(mergeRequestNumber) {
    this.calls.push(["fetchMergeRequest", mergeRequestNumber]);
    return {
      forgeName: this.forgeName,
      mergeRequestNumber,
      url: `memory://merge-requests/${mergeRequestNumber}`,
      title: "T",
      body: "",
      authorLogin: "ana",
      baseRefName: "main",
      headRefName: "f",
      headSha: "abc",
    };
  }

  fetchMergeRequestStatus(mergeRequestNumber) {
    this.calls.push(["fetchMergeRequestStatus", mergeRequestNumber]);
    return this.mergeRequestStatus;
  }

  findMergeRequestUrl(branchName) {
    return this.mergeRequestUrlByBranch.get(branchName);
  }

  openOrUpdateMergeRequest(branchName, document) {
    this.calls.push(["openOrUpdateMergeRequest", branchName, document]);
    if (!this.mergeRequestUrlByBranch.has(branchName))
      this.mergeRequestUrlByBranch.set(branchName, `memory://merge-requests/${this.mergeRequestUrlByBranch.size + 1}`);
    return this.mergeRequestUrlByBranch.get(branchName);
  }

  mergeRequestHeadFetchRef(mergeRequest) {
    return mergeRequest.headRefName;
  }

  postMergeRequestReview(mergeRequestNumber, reviewBody, formalReviewAction) {
    this.calls.push(["postMergeRequestReview", mergeRequestNumber, reviewBody, formalReviewAction]);
    return this.appliesFormalReviews;
  }
}

export class InMemoryTracker {
  trackerType = "jira";
  calls = [];
  transitionNames = [];
  createdTicketCount = 0;

  fetchTicket(ticketReference) {
    this.calls.push(["fetchTicket", ticketReference]);
    return {
      trackerType: this.trackerType,
      ticketReference,
      url: `memory://tickets/${ticketReference}`,
      title: `Ticket ${ticketReference}`,
      body: "",
    };
  }

  createTicket(title, body) {
    this.calls.push(["createTicket", title, body]);
    const ticketReference = `MEM-${(this.createdTicketCount += 1)}`;
    return { trackerType: this.trackerType, ticketReference, url: `memory://tickets/${ticketReference}`, title, body };
  }

  commentOnTicket(ticketReference, commentBody) {
    this.calls.push(["commentOnTicket", ticketReference, commentBody]);
  }

  transitionTicket(ticketReference, transitionName) {
    this.calls.push(["transitionTicket", ticketReference, transitionName]);
    return this.transitionNames.includes(transitionName);
  }

  linkTickets(ticketReference, relatedTicketReference) {
    this.calls.push(["linkTickets", ticketReference, relatedTicketReference]);
  }
}

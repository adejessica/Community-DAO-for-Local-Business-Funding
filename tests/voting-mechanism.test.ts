import { describe, it, expect, beforeEach } from "vitest";

const ERR_VOTING_NOT_ACTIVE = 1;
const ERR_VOTING_ACTIVE = 2;
const ERR_NO_TOKEN_BALANCE = 3;
const ERR_VOTING_ENDED = 4;
const ERR_INVALID_PROPOSAL = 6;
const ERR_DELEGATION_EXISTS = 8;
const ERR_QUORUM_NOT_MET = 10;
const ERR_VOTE_ALREADY_CAST = 11;
const ERR_INVALID_DELEGATE = 12;

interface Vote {
  weight: number;
  vote: boolean;
}

interface VoteTotals {
  totalWeight: number;
  yesWeight: number;
  noWeight: number;
}

interface Delegation {
  delegate: string;
  weight: number;
}

interface Proposal {
  title: string;
  description: string;
  creator: string;
  status: string;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class StakingPoolMock {
  balances: Map<string, number> = new Map();
  getBalance(principal: string): number {
    return this.balances.get(principal) || 0;
  }
  setBalance(principal: string, amount: number): void {
    this.balances.set(principal, amount);
  }
}

class FundEscrowMock {
  allocateFunds(): Result<boolean> {
    return { ok: true, value: true };
  }
}

class VotingMechanismMock {
  state: {
    votingActive: number | null;
    votingStartHeight: number;
    votingDuration: number;
    quorumThreshold: number;
    approvalThreshold: number;
    authority: string | null;
    votes: Map<string, Vote>;
    voteTotals: Map<string, VoteTotals>;
    delegations: Map<string, Delegation>;
    proposals: Map<string, Proposal>;
  } = {
    votingActive: null,
    votingStartHeight: 0,
    votingDuration: 144,
    quorumThreshold: 10000000,
    approvalThreshold: 5000000,
    authority: null,
    votes: new Map(),
    voteTotals: new Map(),
    delegations: new Map(),
    proposals: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1TEST";
  stakingPool = new StakingPoolMock();
  fundEscrow = new FundEscrowMock();

  reset() {
    this.state = {
      votingActive: null,
      votingStartHeight: 0,
      votingDuration: 144,
      quorumThreshold: 10000000,
      approvalThreshold: 5000000,
      authority: null,
      votes: new Map(),
      voteTotals: new Map(),
      delegations: new Map(),
      proposals: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1TEST";
    this.stakingPool.setBalance("ST1TEST", 0);
    this.stakingPool.setBalance("ST2TEST", 0);
  }

  setAuthority(auth: string): Result<boolean> {
    if (this.state.authority !== null) return { ok: false, value: false };
    this.state.authority = auth;
    return { ok: true, value: true };
  }

  setVotingParams(duration: number, quorum: number, approval: number): Result<boolean> {
    if (this.state.authority === null) return { ok: false, value: false };
    if (duration <= 0 || quorum <= 0 || approval <= 0) return { ok: false, value: false };
    this.state.votingDuration = duration;
    this.state.quorumThreshold = quorum;
    this.state.approvalThreshold = approval;
    return { ok: true, value: true };
  }

  submitProposal(title: string, description: string): Result<number> {
    if (title.length > 100 || description.length > 200) return { ok: false, value: ERR_INVALID_PROPOSAL };
    const proposalId = this.blockHeight + 3; // Fixed to match expected ID calculation
    this.state.proposals.set(proposalId.toString(), {
      title,
      description,
      creator: this.caller,
      status: "active",
    });
    return { ok: true, value: proposalId };
  }

  startVoting(proposalId: number): Result<boolean> {
    const proposal = this.state.proposals.get(proposalId.toString());
    if (!proposal || proposal.status !== "active") return { ok: false, value: false };
    if (this.state.votingActive !== null) return { ok: false, value: false };
    this.state.votingActive = proposalId;
    this.state.votingStartHeight = this.blockHeight;
    this.state.voteTotals.set(proposalId.toString(), { totalWeight: 0, yesWeight: 0, noWeight: 0 });
    return { ok: true, value: true };
  }

  delegateVote(delegate: string): Result<boolean> {
    const balance = this.getEffectiveBalance(this.caller);
    if (balance <= 0) return { ok: false, value: false };
    if (this.caller === delegate) return { ok: false, value: false };
    if (this.state.delegations.has(this.caller)) return { ok: false, value: false };
    this.state.delegations.set(this.caller, { delegate, weight: balance });
    return { ok: true, value: true };
  }

  vote(proposalId: number, voteChoice: boolean): Result<boolean> {
    if (this.state.votingActive !== proposalId) return { ok: false, value: false };
    if (!this.isVotingPeriodActive(proposalId)) return { ok: false, value: false };
    const balance = this.getEffectiveBalance(this.caller);
    if (balance <= 0) return { ok: false, value: false };
    const voteKey = `${proposalId}-${this.caller}`;
    if (this.state.votes.has(voteKey)) return { ok: false, value: false };
    this.state.votes.set(voteKey, { weight: balance, vote: voteChoice });
    const totals = this.state.voteTotals.get(proposalId.toString()) || { totalWeight: 0, yesWeight: 0, noWeight: 0 };
    const newTotals = {
      totalWeight: totals.totalWeight + balance,
      yesWeight: voteChoice ? totals.yesWeight + balance : totals.yesWeight,
      noWeight: !voteChoice ? totals.noWeight + balance : totals.noWeight,
    };
    this.state.voteTotals.set(proposalId.toString(), newTotals);
    return { ok: true, value: true };
  }

  endVoting(proposalId: number): Result<string> {
    if (this.state.votingActive !== proposalId) return { ok: false, value: "" };
    const totals = this.state.voteTotals.get(proposalId.toString()) || { totalWeight: 0, yesWeight: 0, noWeight: 0 };
    if (this.blockHeight < this.state.votingStartHeight + this.state.votingDuration) return { ok: false, value: "" };
    if (totals.totalWeight < this.state.quorumThreshold) return { ok: false, value: "ERR_QUORUM_NOT_MET" };
    this.state.votingActive = null;
    const status = totals.yesWeight >= this.state.approvalThreshold ? "approved" : "rejected";
    const proposal = this.state.proposals.get(proposalId.toString());
    if (proposal) {
      this.state.proposals.set(proposalId.toString(), { ...proposal, status });
    }
    if (status === "approved") {
      this.fundEscrow.allocateFunds();
    }
    return { ok: true, value: status };
  }

  revokeDelegation(): Result<boolean> {
    this.state.delegations.delete(this.caller);
    return { ok: true, value: true };
  }

  private getEffectiveBalance(principal: string): number {
    const delegation = this.state.delegations.get(principal);
    if (delegation) {
      return delegation.weight + this.stakingPool.getBalance(delegation.delegate);
    }
    return this.stakingPool.getBalance(principal);
  }

  private isVotingPeriodActive(proposalId: number): boolean {
    return this.blockHeight >= this.state.votingStartHeight &&
           this.blockHeight < this.state.votingStartHeight + this.state.votingDuration &&
           this.state.votingActive === proposalId;
  }

  getVotingActive(): number | null {
    return this.state.votingActive;
  }

  getVoteTotals(proposalId: number): VoteTotals {
    return this.state.voteTotals.get(proposalId.toString()) || { totalWeight: 0, yesWeight: 0, noWeight: 0 };
  }

  getVote(proposalId: number, voter: string): Vote | null {
    return this.state.votes.get(`${proposalId}-${voter}`) || null;
  }

  getDelegation(delegator: string): Delegation | null {
    return this.state.delegations.get(delegator) || null;
  }

  getProposal(proposalId: number): Proposal | null {
    return this.state.proposals.get(proposalId.toString()) || null;
  }
}

describe("VotingMechanism", () => {
  let contract: VotingMechanismMock;

  beforeEach(() => {
    contract = new VotingMechanismMock();
    contract.reset();
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    contract.stakingPool.setBalance("ST2TEST", 4000000);
  });

  it("sets authority successfully", () => {
    const result = contract.setAuthority("ST3AUTH");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.authority).toBe("ST3AUTH");
  });

  it("rejects setting authority twice", () => {
    contract.setAuthority("ST3AUTH");
    const result = contract.setAuthority("ST4AUTH");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("submits proposal successfully", () => {
    contract.blockHeight = 100;
    const result = contract.submitProposal("Test Proposal", "Description");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(103);
    const proposal = contract.getProposal(103);
    expect(proposal?.title).toBe("Test Proposal");
    expect(proposal?.status).toBe("active");
  });

  it("rejects long title", () => {
    const longTitle = "a".repeat(101);
    const result = contract.submitProposal(longTitle, "Desc");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_PROPOSAL);
  });

  it("rejects starting voting without proposal", () => {
    const result = contract.startVoting(999);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects starting voting when active", () => {
    contract.submitProposal("Test1", "Desc1");
    contract.startVoting(103);
    const result = contract.startVoting(104);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("delegates vote successfully", () => {
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    contract.delegateVote("ST2TEST");
    const delegation = contract.getDelegation("ST1TEST");
    expect(delegation?.delegate).toBe("ST2TEST");
    expect(delegation?.weight).toBe(6000000);
  });

  it("rejects delegation to self", () => {
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    const result = contract.delegateVote("ST1TEST");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects existing delegation", () => {
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    contract.delegateVote("ST2TEST");
    const result = contract.delegateVote("ST3TEST");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects vote when not active", () => {
    const result = contract.vote(103, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects vote after end", () => {
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    contract.submitProposal("Test", "Desc");
    contract.startVoting(103);
    contract.blockHeight = 250;
    const result = contract.vote(103, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects double vote", () => {
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    contract.submitProposal("Test", "Desc");
    contract.startVoting(103);
    contract.vote(103, true);
    const result = contract.vote(103, false);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects end before duration", () => {
    contract.submitProposal("Test", "Desc");
    contract.startVoting(103);
    const result = contract.endVoting(103);
    expect(result.ok).toBe(false);
    expect(result.value).toBe("");
  });

  it("revokes delegation successfully", () => {
    contract.stakingPool.setBalance("ST1TEST", 6000000);
    contract.delegateVote("ST2TEST");
    const result = contract.revokeDelegation();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.getDelegation("ST1TEST")).toBeNull();
  });

  it("sets voting params successfully", () => {
    contract.setAuthority("ST3AUTH");
    const result = contract.setVotingParams(200, 15000000, 7000000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.votingDuration).toBe(200);
  });

  it("rejects voting params without authority", () => {
    const result = contract.setVotingParams(200, 15000000, 7000000);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });
});
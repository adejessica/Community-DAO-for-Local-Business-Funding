(impl-trait .voting-trait-v1.voting-trait)

(define-constant ERR-VOTING-NOT-ACTIVE u1)
(define-constant ERR-VOTING-ACTIVE u2)
(define-constant ERR-NO-TOKEN-BALANCE u3)
(define-constant ERR-VOTING-ENDED u4)
(define-constant ERR-THRESHOLD-NOT-MET u5)
(define-constant ERR-INVALID-PROPOSAL u6)
(define-constant ERR-NOT-AUTHORIZED u7)
(define-constant ERR-DELEGATION-EXISTS u8)
(define-constant ERR-DELEGATION-NOT-FOUND u9)
(define-constant ERR-QUORUM-NOT-MET u10)
(define-constant ERR-VOTE-ALREADY-CAST u11)
(define-constant ERR-INVALID-DELEGATE u12)

(define-data-var voting-active (optional uint) none)
(define-data-var voting-start-height uint u0)
(define-data-var voting-duration uint u144)
(define-data-var quorum-threshold uint u10000000)
(define-data-var approval-threshold uint u5000000)
(define-data-var authority (optional principal) none)

(define-map votes {proposal-id: uint, voter: principal} {weight: uint, vote: bool})
(define-map vote-totals {proposal-id: uint} {total-weight: uint, yes-weight: uint, no-weight: uint})
(define-map delegations {delegator: principal} {delegate: principal, weight: uint})
(define-map proposals {proposal-id: uint} {title: (string-utf8 100), description: (string-utf8 200), creator: principal, status: (string-utf8 20)})

(define-read-only (get-voting-active)
  (var-get voting-active))

(define-read-only (get-vote-totals (proposal-id uint))
  (default-to {total-weight: u0, yes-weight: u0, no-weight: u0} (map-get? vote-totals {proposal-id: proposal-id})))

(define-read-only (get-vote (proposal-id uint) (voter principal))
  (map-get? votes {proposal-id: proposal-id, voter: voter}))

(define-read-only (get-delegation (delegator principal))
  (map-get? delegations {delegator: delegator}))

(define-read-only (get-proposal (proposal-id uint))
  (map-get? proposals {proposal-id: proposal-id}))

(define-private (validate-proposal (proposal-id uint))
  (let ((proposal (unwrap! (map-get? proposals {proposal-id: proposal-id}) (err ERR-INVALID-PROPOSAL))))
    (asserts! (is-eq (get status proposal) "active") (err ERR-INVALID-PROPOSAL))
    (ok true)))

(define-private (get-effective-balance (voter principal))
  (let ((delegation (map-get? delegations {delegator: voter})))
    (match delegation
      d (+ (get weight d) (contract-call? .staking-pool get-balance (get delegate d)))
      (contract-call? .staking-pool get-balance voter))))

(define-private (is-voting-period-active (proposal-id uint))
  (let ((active (unwrap! (var-get voting-active) false))
        (start (var-get voting-start-height))
        (duration (var-get voting-duration)))
    (and (is-eq active proposal-id)
         (>= block-height start)
         (< block-height (+ start duration)))))

(define-public (set-authority (auth principal))
  (begin
    (asserts! (is-none (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (var-set authority (some auth))
    (ok true)))

(define-public (set-voting-params (duration uint) (quorum uint) (approval uint))
  (begin
    (asserts! (is-some (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (asserts! (> duration u0) (err ERR-INVALID-PROPOSAL))
    (asserts! (> quorum u0) (err ERR-INVALID-PROPOSAL))
    (asserts! (> approval u0) (err ERR-INVALID-PROPOSAL))
    (var-set voting-duration duration)
    (var-set quorum-threshold quorum)
    (var-set approval-threshold approval)
    (ok true)))

(define-public (submit-proposal (title (string-utf8 100)) (description (string-utf8 200)))
  (begin
    (asserts! (<= (len title) u100) (err ERR-INVALID-PROPOSAL))
    (asserts! (<= (len description) u200) (err ERR-INVALID-PROPOSAL))
    (let ((proposal-id (+ block-height (len title))))
      (map-set proposals {proposal-id: proposal-id}
        {title: title, description: description, creator: tx-sender, status: "active"})
      (print {event: "proposal-submitted", id: proposal-id})
      (ok proposal-id))))

(define-public (start-voting (proposal-id uint))
  (begin
    (try! (validate-proposal proposal-id))
    (asserts! (is-none (var-get voting-active)) (err ERR-VOTING-ACTIVE))
    (var-set voting-active (some proposal-id))
    (var-set voting-start-height block-height)
    (map-set vote-totals {proposal-id: proposal-id} {total-weight: u0, yes-weight: u0, no-weight: u0})
    (print {event: "voting-started", id: proposal-id})
    (ok true)))

(define-public (delegate-vote (delegate principal))
  (let ((balance (get-effective-balance tx-sender)))
    (asserts! (> balance u0) (err ERR-NO-TOKEN-BALANCE))
    (asserts! (not (is-eq tx-sender delegate)) (err ERR-INVALID-DELEGATE))
    (asserts! (is-none (map-get? delegations {delegator: tx-sender})) (err ERR-DELEGATION-EXISTS))
    (map-set delegations {delegator: tx-sender} {delegate: delegate, weight: balance})
    (print {event: "vote-delegated", delegator: tx-sender, delegate: delegate})
    (ok true)))

(define-public (vote (proposal-id uint) (vote-choice bool))
  (let ((active (unwrap! (var-get voting-active) (err ERR-VOTING-NOT-ACTIVE)))
        (balance (get-effective-balance tx-sender)))
    (asserts! (is-eq active proposal-id) (err ERR-VOTING-NOT-ACTIVE))
    (asserts! (is-voting-period-active proposal-id) (err ERR-VOTING-ENDED))
    (asserts! (> balance u0) (err ERR-NO-TOKEN-BALANCE))
    (asserts! (is-none (map-get? votes {proposal-id: proposal-id, voter: tx-sender})) (err ERR-VOTE-ALREADY-CAST))
    (map-set votes {proposal-id: proposal-id, voter: tx-sender} {weight: balance, vote: vote-choice})
    (let ((totals (unwrap! (map-get? vote-totals {proposal-id: proposal-id}) {total-weight: u0, yes-weight: u0, no-weight: u0})))
      (map-set vote-totals {proposal-id: proposal-id}
        {total-weight: (+ (get total-weight totals) balance),
         yes-weight: (if vote-choice (+ (get yes-weight totals) balance) (get yes-weight totals)),
         no-weight: (if (not vote-choice) (+ (get no-weight totals) balance) (get no-weight totals))}))
    (print {event: "vote-cast", proposal: proposal-id, voter: tx-sender, choice: vote-choice})
    (ok true)))

(define-public (end-voting (proposal-id uint))
  (let ((active (unwrap! (var-get voting-active) (err ERR-VOTING-NOT-ACTIVE)))
        (totals (unwrap! (map-get? vote-totals {proposal-id: proposal-id}) {total-weight: u0, yes-weight: u0, no-weight: u0})))
    (asserts! (is-eq active proposal-id) (err ERR-VOTING-NOT-ACTIVE))
    (asserts! (>= block-height (+ (var-get voting-start-height) (var-get voting-duration))) (err ERR-VOTING-ENDED))
    (asserts! (>= (get total-weight totals) (var-get quorum-threshold)) (err ERR-QUORUM-NOT-MET))
    (var-set voting-active none)
    (let ((status (if (>= (get yes-weight totals) (var-get approval-threshold)) "approved" "rejected")))
      (map-set proposals {proposal-id: proposal-id} (merge (unwrap! (map-get? proposals {proposal-id: proposal-id}) {}) {status: status}))
      (if (is-eq status "approved")
        (try! (contract-call? .fund-escrow allocate-funds proposal-id))
        (print {event: "proposal-rejected", id: proposal-id}))
      (print {event: "voting-ended", id: proposal-id, status: status})
      (ok status))))

(define-public (revoke-delegation)
  (map-delete delegations {delegator: tx-sender})
  (print {event: "delegation-revoked", delegator: tx-sender})
  (ok true))
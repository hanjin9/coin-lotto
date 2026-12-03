// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title CoinLottoVault — COIN LOTTO 당첨금 금고 (Optimism: WLD · USDT.e)
 *
 * 신뢰 모델
 *  1. 응모 확정(commit)은 추첨 시각보다 COMMIT_MARGIN 이상 먼저여야 한다. 컨트랙트가 시각을 직접 검사하므로
 *     추첨 결과를 본 뒤 당첨 응모권을 끼워넣은 집합은 온체인에 올릴 수 없다.
 *  2. 당첨번호와 지급 루트는 서명자 QUORUM명이 같은 값을 승인해야 확정된다.
 *  3. 루트가 확정되면 그 총액만큼 금고 잔액이 예약(reserved)된다. 예약분은 당첨자 청구로만 빠져나간다.
 *     서명자 전원이 합의해도 예약분은 출금할 수 없다 (withdrawUnreserved는 여유분만 대상).
 *  4. 루트는 이의기간(CHALLENGE_PERIOD) 안에만 취소할 수 있고, 그 뒤에는 변경·취소가 불가능하다.
 *  5. 청구는 누구나 대신 실행할 수 있지만 토큰은 항상 리프에 적힌 계정으로만 간다 (가스 대납 가능).
 *  6. 일시정지 기간만큼 청구 기한이 자동 연장된다. 정지시켜 놓고 기한을 넘기는 방법은 통하지 않는다.
 *
 * 리프 = keccak256(bytes.concat(keccak256(abi.encode(round, token, index, account, amount))))
 *        (OpenZeppelin StandardMerkleTree 형식)
 */
contract CoinLottoVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ───────── 오류 ─────────
    error NotSigner();
    error NotCommitter();
    error AlreadyExecuted();
    error BadConfig();
    error BadRound();
    error TooEarly();
    error TooLate();
    error AlreadyCommitted();
    error NotCommitted();
    error AlreadyFinalized();
    error DrawNotFinalized();
    error InvalidNumbers();
    error TokenNotAllowed();
    error RootExists();
    error NoRoot();
    error BadParams();
    error Underfunded();
    error NotActiveYet();
    error ChallengeOver();
    error Expired();
    error NotExpired();
    error AlreadyClaimed();
    error InvalidProof();
    error ExceedsTotal();
    error AlreadyReleased();
    error IsPaused();
    error NotPaused();
    error InsufficientUnreserved();

    // ───────── 이벤트 ─────────
    event Approved(bytes32 indexed actionId, address indexed signer);
    event EntriesCommitted(uint32 indexed round, bytes32 root, uint64 count);
    event DrawFinalized(uint32 indexed round, uint8[6] nums, uint8 bonus);
    event RootPublished(uint32 indexed round, address indexed token, bytes32 root, uint256 total, uint64 activeAt, uint64 deadline);
    event RootCancelled(uint32 indexed round, address indexed token, bytes32 root);
    event Claimed(uint32 indexed round, address indexed token, uint256 index, address indexed account, uint256 amount);
    event Released(uint32 indexed round, address indexed token, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event Paused(address indexed by);
    event Unpaused();
    event SignerRotated(address indexed oldSigner, address indexed newSigner);
    event CommitterSet(address indexed committer);
    event TokenAllowed(address indexed token, bool allowed);

    // ───────── 일정 (불변) ─────────
    uint64 public constant ROUND_INTERVAL = 7 days;
    uint64 public constant DRAW_INPUT_LEAD = 10 minutes;   // 실제 방송 추첨은 기준 시각 10분 전
    uint32 public immutable BASE_ROUND;
    uint64 public immutable BASE_DRAW_TIME;
    uint64 public immutable SALES_CLOSE_LEAD;
    uint64 public immutable COMMIT_MARGIN;
    uint64 public immutable CHALLENGE_PERIOD;
    uint64 public immutable MIN_CLAIM_WINDOW;
    uint8 public immutable QUORUM;

    // ───────── 상태 ─────────
    struct Draw { uint8[6] nums; uint8 bonus; uint64 finalizedAt; }
    struct Commit { bytes32 root; uint64 count; uint64 at; }
    struct Payout {
        bytes32 root;
        uint256 total;
        uint256 claimed;
        uint64 activeAt;
        uint64 deadline;
        uint64 pausedSnapshot;
        bool released;
    }

    address[] private _signers;
    mapping(address => bool) public isSigner;
    uint32 public signerEpoch;
    address public committer;

    mapping(address => bool) public tokenAllowed;
    mapping(address => uint256) public reserved;

    mapping(uint32 => Draw) private _draws;
    mapping(uint32 => Commit) public commits;
    mapping(uint32 => mapping(address => Payout)) public payouts;
    mapping(uint32 => mapping(address => uint32)) public publishNonce;
    mapping(uint32 => mapping(address => mapping(uint256 => uint256))) private _claimedBits;

    mapping(bytes32 => mapping(address => bool)) public approvedBy;
    mapping(bytes32 => bool) public executed;

    uint64 public pausedSince;
    uint64 public totalPaused;
    uint32 public pauseCount;

    constructor(
        address[] memory signers_, uint8 quorum_, address committer_, address[] memory tokens_,
        uint32 baseRound_, uint64 baseDrawTime_, uint64 salesCloseLead_, uint64 commitMargin_,
        uint64 challengePeriod_, uint64 minClaimWindow_
    ) {
        uint256 n = signers_.length;
        if (n < 2 || n > 9 || quorum_ < 2 || quorum_ > n) revert BadConfig();
        for (uint256 i; i < n; ++i) {
            address s = signers_[i];
            if (s == address(0) || isSigner[s]) revert BadConfig();
            isSigner[s] = true;
            _signers.push(s);
        }
        if (baseDrawTime_ == 0 || commitMargin_ <= DRAW_INPUT_LEAD || salesCloseLead_ <= commitMargin_ || salesCloseLead_ >= ROUND_INTERVAL) revert BadConfig();
        if (minClaimWindow_ < 1 days) revert BadConfig();
        QUORUM = quorum_;
        committer = committer_;
        BASE_ROUND = baseRound_;
        BASE_DRAW_TIME = baseDrawTime_;
        SALES_CLOSE_LEAD = salesCloseLead_;
        COMMIT_MARGIN = commitMargin_;
        CHALLENGE_PERIOD = challengePeriod_;
        MIN_CLAIM_WINDOW = minClaimWindow_;
        for (uint256 i; i < tokens_.length; ++i) {
            if (tokens_[i] == address(0)) revert BadConfig();
            tokenAllowed[tokens_[i]] = true;
            emit TokenAllowed(tokens_[i], true);
        }
        emit CommitterSet(committer_);
    }

    // ───────── 조회 ─────────
    function signers() external view returns (address[] memory) { return _signers; }

    function drawTime(uint32 round) public view returns (uint64) {
        if (round < BASE_ROUND) revert BadRound();
        return BASE_DRAW_TIME + uint64(round - BASE_ROUND) * ROUND_INTERVAL;
    }
    function cutoffTime(uint32 round) public view returns (uint64) { return drawTime(round) - SALES_CLOSE_LEAD; }

    function drawOf(uint32 round) external view returns (uint8[6] memory nums, uint8 bonus, uint64 finalizedAt) {
        Draw storage d = _draws[round];
        return (d.nums, d.bonus, d.finalizedAt);
    }
    function isClaimed(uint32 round, address token, uint256 index) public view returns (bool) {
        return _claimedBits[round][token][index >> 8] & (1 << (index & 255)) != 0;
    }
    function unreserved(address token) public view returns (uint256) {
        uint256 bal = IERC20(token).balanceOf(address(this));
        uint256 r = reserved[token];
        return bal > r ? bal - r : 0;
    }
    function effectiveDeadline(uint32 round, address token) public view returns (uint64) {
        Payout storage p = payouts[round][token];
        return p.deadline + (_pausedNow() - p.pausedSnapshot);
    }
    function approvalCount(bytes32 actionId) public view returns (uint256 n) {
        for (uint256 i; i < _signers.length; ++i) if (approvedBy[actionId][_signers[i]]) ++n;
    }
    function leafOf(uint32 round, address token, uint256 index, address account, uint256 amount) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(round, token, index, account, amount))));
    }

    // ───────── 내부 ─────────
    function _pausedNow() internal view returns (uint64) {
        return totalPaused + (pausedSince != 0 ? uint64(block.timestamp) - pausedSince : 0);
    }
    /// @dev 호출자의 승인을 기록하고, 현재 서명자 집합 기준으로 정족수에 도달했으면 true (1회만).
    function _approve(bytes32 actionId) internal returns (bool) {
        if (!isSigner[msg.sender]) revert NotSigner();
        if (executed[actionId]) revert AlreadyExecuted();
        if (!approvedBy[actionId][msg.sender]) {
            approvedBy[actionId][msg.sender] = true;
            emit Approved(actionId, msg.sender);
        }
        if (approvalCount(actionId) < QUORUM) return false;
        executed[actionId] = true;
        return true;
    }

    // ───────── 1. 응모 확정 ─────────
    /// @notice 판매 마감 후 ~ 추첨 COMMIT_MARGIN 전 사이에만, 회차당 한 번.
    function commitEntries(uint32 round, bytes32 root, uint64 count) external {
        if (msg.sender != committer && !isSigner[msg.sender]) revert NotCommitter();
        if (root == bytes32(0)) revert BadParams();
        if (commits[round].at != 0) revert AlreadyCommitted();
        if (block.timestamp < cutoffTime(round)) revert TooEarly();
        if (block.timestamp > drawTime(round) - COMMIT_MARGIN) revert TooLate();
        commits[round] = Commit({root: root, count: count, at: uint64(block.timestamp)});
        emit EntriesCommitted(round, root, count);
    }

    // ───────── 2. 당첨번호 확정 (M-of-N) ─────────
    function finalizeDraw(uint32 round, uint8[6] calldata nums, uint8 bonus) external {
        if (_draws[round].finalizedAt != 0) revert AlreadyFinalized();
        if (block.timestamp < drawTime(round) - DRAW_INPUT_LEAD) revert TooEarly();
        if (bonus < 1 || bonus > 45) revert InvalidNumbers();
        uint8 prev;
        for (uint256 i; i < 6; ++i) {
            uint8 v = nums[i];
            if (v < 1 || v > 45 || v <= prev || v == bonus) revert InvalidNumbers();   // 오름차순 강제 → 표기 유일
            prev = v;
        }
        if (!_approve(keccak256(abi.encode("DRAW", round, nums, bonus)))) return;
        _draws[round] = Draw({nums: nums, bonus: bonus, finalizedAt: uint64(block.timestamp)});
        emit DrawFinalized(round, nums, bonus);
    }

    // ───────── 3. 지급 루트 확정 (M-of-N) ─────────
    function publishRoot(uint32 round, address token, bytes32 root, uint256 total, uint64 deadline) external {
        if (!tokenAllowed[token]) revert TokenNotAllowed();
        if (_draws[round].finalizedAt == 0) revert DrawNotFinalized();
        if (commits[round].at == 0) revert NotCommitted();
        if (payouts[round][token].root != bytes32(0)) revert RootExists();
        if (root == bytes32(0) || total == 0) revert BadParams();
        if (deadline < block.timestamp + CHALLENGE_PERIOD + MIN_CLAIM_WINDOW) revert BadParams();
        if (!_approve(keccak256(abi.encode("ROOT", round, token, root, total, deadline, publishNonce[round][token])))) return;
        if (IERC20(token).balanceOf(address(this)) < reserved[token] + total) revert Underfunded();
        reserved[token] += total;
        uint64 activeAt = uint64(block.timestamp) + CHALLENGE_PERIOD;
        payouts[round][token] = Payout({root: root, total: total, claimed: 0, activeAt: activeAt, deadline: deadline, pausedSnapshot: _pausedNow(), released: false});
        emit RootPublished(round, token, root, total, activeAt, deadline);
    }

    /// @notice 이의기간 안에만 취소 가능. 그 뒤에는 누구도 되돌릴 수 없다.
    function cancelRoot(uint32 round, address token) external {
        Payout storage p = payouts[round][token];
        if (p.root == bytes32(0)) revert NoRoot();
        if (block.timestamp >= p.activeAt) revert ChallengeOver();
        if (!_approve(keccak256(abi.encode("CANCEL", round, token, p.root, publishNonce[round][token])))) return;
        bytes32 root = p.root;
        reserved[token] -= p.total;
        delete payouts[round][token];
        publishNonce[round][token] += 1;
        emit RootCancelled(round, token, root);
    }

    // ───────── 4. 청구 ─────────
    function claim(uint32 round, address token, uint256 index, address account, uint256 amount, bytes32[] calldata proof) external nonReentrant {
        if (pausedSince != 0) revert IsPaused();
        Payout storage p = payouts[round][token];
        if (p.root == bytes32(0)) revert NoRoot();
        if (block.timestamp < p.activeAt) revert NotActiveYet();
        if (p.released || block.timestamp > effectiveDeadline(round, token)) revert Expired();
        if (isClaimed(round, token, index)) revert AlreadyClaimed();
        if (!MerkleProof.verifyCalldata(proof, p.root, leafOf(round, token, index, account, amount))) revert InvalidProof();
        if (p.claimed + amount > p.total) revert ExceedsTotal();       // 루트가 잘못돼도 다른 회차 재원은 건드릴 수 없다
        _claimedBits[round][token][index >> 8] |= (1 << (index & 255));
        p.claimed += amount;
        reserved[token] -= amount;
        emit Claimed(round, token, index, account, amount);
        IERC20(token).safeTransfer(account, amount);
    }

    /// @notice 기한이 지난 회차의 미청구분을 예약에서 풀어 여유분으로 돌린다. 누구나 실행 가능.
    function releaseExpired(uint32 round, address token) external {
        if (pausedSince != 0) revert IsPaused();
        Payout storage p = payouts[round][token];
        if (p.root == bytes32(0)) revert NoRoot();
        if (p.released) revert AlreadyReleased();
        if (block.timestamp <= effectiveDeadline(round, token)) revert NotExpired();
        uint256 remaining = p.total - p.claimed;
        p.released = true;
        reserved[token] -= remaining;
        emit Released(round, token, remaining);
    }

    // ───────── 5. 운영 (M-of-N) ─────────
    /// @notice 예약되지 않은 여유분만 출금할 수 있다.
    function withdrawUnreserved(address token, address to, uint256 amount, bytes32 salt) external nonReentrant {
        if (to == address(0) || amount == 0) revert BadParams();
        if (!_approve(keccak256(abi.encode("WITHDRAW", token, to, amount, salt)))) return;
        if (amount > unreserved(token)) revert InsufficientUnreserved();
        emit Withdrawn(token, to, amount);
        IERC20(token).safeTransfer(to, amount);
    }

    /// @notice 서명자 누구나 즉시 정지시킬 수 있다 (사고 대응). 재개는 정족수.
    function pause() external {
        if (!isSigner[msg.sender]) revert NotSigner();
        if (pausedSince != 0) revert IsPaused();
        pausedSince = uint64(block.timestamp);
        pauseCount += 1;
        emit Paused(msg.sender);
    }
    function unpause() external {
        if (pausedSince == 0) revert NotPaused();
        if (!_approve(keccak256(abi.encode("UNPAUSE", pauseCount)))) return;
        totalPaused += uint64(block.timestamp) - pausedSince;
        pausedSince = 0;
        emit Unpaused();
    }

    function rotateSigner(address oldSigner, address newSigner) external {
        if (!isSigner[oldSigner] || newSigner == address(0) || isSigner[newSigner]) revert BadParams();
        if (!_approve(keccak256(abi.encode("ROTATE", oldSigner, newSigner, signerEpoch)))) return;
        for (uint256 i; i < _signers.length; ++i) {
            if (_signers[i] == oldSigner) { _signers[i] = newSigner; break; }
        }
        isSigner[oldSigner] = false;
        isSigner[newSigner] = true;
        signerEpoch += 1;
        emit SignerRotated(oldSigner, newSigner);
    }

    function setCommitter(address newCommitter) external {
        if (!_approve(keccak256(abi.encode("COMMITTER", newCommitter, committer)))) return;
        committer = newCommitter;
        emit CommitterSet(newCommitter);
    }

    function allowToken(address token, bool allowed, bytes32 salt) external {
        if (token == address(0)) revert BadParams();
        if (!_approve(keccak256(abi.encode("TOKEN", token, allowed, salt)))) return;
        tokenAllowed[token] = allowed;
        emit TokenAllowed(token, allowed);
    }
}

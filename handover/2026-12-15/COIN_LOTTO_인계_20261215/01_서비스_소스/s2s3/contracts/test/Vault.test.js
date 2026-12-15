const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time, loadFixture } = require('@nomicfoundation/hardhat-network-helpers');
// 서버가 실제로 쓰는 머클 빌더를 그대로 가져와 검증한다 (서버↔컨트랙트 형식 불일치 방지)
const { buildPayoutTree } = require('../../server/functions/src/vault');

const LEAD = 8 * 3600 + 45 * 60, MARGIN = 30 * 60, CHALLENGE = 12 * 3600, MINWIN = 30 * 86400, WEEK = 7 * 86400;
const NUMS = [3, 15, 22, 31, 38, 44], BONUS = 7, R0 = 1239;
const E18 = 10n ** 18n, E6 = 10n ** 6n;

async function fixture() {
  const [deployer, s1, s2, s3, committer, treasury, alice, bob, carol, outsider] = await ethers.getSigners();
  const WLD = await (await ethers.getContractFactory('MockERC20')).deploy('Worldcoin', 'WLD', 18);
  const USDT = await (await ethers.getContractFactory('MockUSDT')).deploy();
  const baseDraw = (await time.latest()) + WEEK;
  const Vault = await ethers.getContractFactory('CoinLottoVault');
  const vault = await Vault.deploy([s1.address, s2.address, s3.address], 2, committer.address, [WLD.target, USDT.target], R0, baseDraw, LEAD, MARGIN, CHALLENGE, MINWIN);
  await WLD.mint(treasury.address, 1_000_000n * E18); await USDT.mint(treasury.address, 1_000_000n * E6);
  return { vault, WLD, USDT, baseDraw, deployer, s1, s2, s3, committer, treasury, alice, bob, carol, outsider, Vault };
}
const drawT = (f, r) => f.baseDraw + (r - R0) * WEEK;
const rootOf = (n) => ethers.keccak256(ethers.toUtf8Bytes('entries-' + n));
async function commit(f, r) { await time.increaseTo(drawT(f, r) - LEAD + 60); await f.vault.connect(f.committer).commitEntries(r, rootOf(r), 100); }
async function finalize(f, r) { await time.increaseTo(drawT(f, r)); await f.vault.connect(f.s1).finalizeDraw(r, NUMS, BONUS); await f.vault.connect(f.s2).finalizeDraw(r, NUMS, BONUS); }
function mkTree(r, token, list) { return buildPayoutTree(r, token.target, list.map((x, i) => ({ payoutId: 'p' + String(i).padStart(4, '0'), account: x[0].address || x[0], amountAtomic: x[1].toString() }))); }
async function publish(f, r, token, list, opts = {}) {
  const t = mkTree(r, token, list);
  const deadline = opts.deadline || (await time.latest()) + CHALLENGE + MINWIN + 3600;
  if (opts.fund !== false) await token.connect(f.treasury).transfer(f.vault.target, opts.fundAmount ?? t.total);
  await f.vault.connect(f.s1).publishRoot(r, token.target, t.root, opts.total ?? t.total, deadline);
  await f.vault.connect(f.s2).publishRoot(r, token.target, t.root, opts.total ?? t.total, deadline);
  return { ...t, deadline };
}
async function ready(f, r, token, list, opts) { await commit(f, r); await finalize(f, r); const t = await publish(f, r, token, list, opts); await time.increase(CHALLENGE + 1); return t; }
const doClaim = (f, r, token, t, i, by) => f.vault.connect(by || f.outsider).claim(r, token.target, i, t.leaves[i].account, t.leaves[i].amountAtomic, t.leaves[i].proof);

describe('CoinLottoVault', () => {
  describe('배포 설정', () => {
    it('잘못된 서명자·정족수·일정은 거부한다', async () => {
      const f = await loadFixture(fixture);
      const d = (signers, q, lead = LEAD, margin = MARGIN, minw = MINWIN) => f.Vault.deploy(signers, q, f.committer.address, [f.WLD.target], R0, f.baseDraw, lead, margin, CHALLENGE, minw);
      const A = [f.s1.address, f.s2.address, f.s3.address];
      await expect(d(A, 1)).to.be.revertedWithCustomError(f.vault, 'BadConfig');            // 단독 승인 금지
      await expect(d(A, 4)).to.be.revertedWithCustomError(f.vault, 'BadConfig');
      await expect(d([f.s1.address], 2)).to.be.revertedWithCustomError(f.vault, 'BadConfig');
      await expect(d([f.s1.address, f.s1.address, f.s2.address], 2)).to.be.revertedWithCustomError(f.vault, 'BadConfig');
      await expect(d([f.s1.address, ethers.ZeroAddress], 2)).to.be.revertedWithCustomError(f.vault, 'BadConfig');
      await expect(d(A, 2, LEAD, 600)).to.be.revertedWithCustomError(f.vault, 'BadConfig'); // 확정 마진은 방송 추첨(10분 전)보다 길어야
      await expect(d(A, 2, MARGIN, MARGIN)).to.be.revertedWithCustomError(f.vault, 'BadConfig');
      await expect(d(A, 2, LEAD, MARGIN, 3600)).to.be.revertedWithCustomError(f.vault, 'BadConfig');
      expect(await f.vault.signers()).to.deep.equal(A);
      expect(await f.vault.drawTime(R0 + 2)).to.equal(f.baseDraw + 2 * WEEK);
      expect(await f.vault.cutoffTime(R0)).to.equal(f.baseDraw - LEAD);
      await expect(f.vault.drawTime(R0 - 1)).to.be.revertedWithCustomError(f.vault, 'BadRound');
    });
  });

  describe('응모 확정 — 추첨 전에만', () => {
    it('마감 전에는 못 올린다 / 창 안에서 한 번만 / 권한자만', async () => {
      const f = await loadFixture(fixture);
      await expect(f.vault.connect(f.committer).commitEntries(R0, rootOf(1), 10)).to.be.revertedWithCustomError(f.vault, 'TooEarly');
      await time.increaseTo(drawT(f, R0) - LEAD + 1);
      await expect(f.vault.connect(f.outsider).commitEntries(R0, rootOf(1), 10)).to.be.revertedWithCustomError(f.vault, 'NotCommitter');
      await expect(f.vault.connect(f.committer).commitEntries(R0, ethers.ZeroHash, 10)).to.be.revertedWithCustomError(f.vault, 'BadParams');
      await expect(f.vault.connect(f.committer).commitEntries(R0, rootOf(1), 10)).to.emit(f.vault, 'EntriesCommitted').withArgs(R0, rootOf(1), 10);
      await expect(f.vault.connect(f.committer).commitEntries(R0, rootOf(2), 11)).to.be.revertedWithCustomError(f.vault, 'AlreadyCommitted');
      await expect(f.vault.connect(f.s1).commitEntries(R0, rootOf(2), 11)).to.be.revertedWithCustomError(f.vault, 'AlreadyCommitted');
    });
    it('추첨 30분 전을 넘기면 영원히 못 올린다 → 그 회차는 금고 지급 불가', async () => {
      const f = await loadFixture(fixture);
      await time.increaseTo(drawT(f, R0) - MARGIN + 1);
      await expect(f.vault.connect(f.committer).commitEntries(R0, rootOf(1), 10)).to.be.revertedWithCustomError(f.vault, 'TooLate');
      await time.increaseTo(drawT(f, R0) + 60);
      await expect(f.vault.connect(f.s1).commitEntries(R0, rootOf(1), 10)).to.be.revertedWithCustomError(f.vault, 'TooLate');   // 서명자도 불가
      await f.vault.connect(f.s1).finalizeDraw(R0, NUMS, BONUS); await f.vault.connect(f.s2).finalizeDraw(R0, NUMS, BONUS);
      const t = mkTree(R0, f.WLD, [[f.alice, 5n * E18]]);
      await f.WLD.connect(f.treasury).transfer(f.vault.target, t.total);
      await expect(f.vault.connect(f.s1).publishRoot(R0, f.WLD.target, t.root, t.total, (await time.latest()) + CHALLENGE + MINWIN + 60)).to.be.revertedWithCustomError(f.vault, 'NotCommitted');
    });
  });

  describe('당첨번호 확정 — 2인 일치', () => {
    it('추첨 전 입력 불가, 형식 검증, 서로 다른 두 서명자가 같은 번호를 내야 확정', async () => {
      const f = await loadFixture(fixture);
      await expect(f.vault.connect(f.s1).finalizeDraw(R0, NUMS, BONUS)).to.be.revertedWithCustomError(f.vault, 'TooEarly');
      await time.increaseTo(drawT(f, R0) - 600 + 1);                              // 방송 추첨 시각(기준 10분 전)부터 허용
      for (const [n, b] of [[[15, 3, 22, 31, 38, 44], 7], [[3, 3, 22, 31, 38, 44], 7], [[0, 15, 22, 31, 38, 44], 7], [[3, 15, 22, 31, 38, 46], 7], [NUMS, 44], [NUMS, 0], [NUMS, 46]])
        await expect(f.vault.connect(f.s1).finalizeDraw(R0, n, b)).to.be.revertedWithCustomError(f.vault, 'InvalidNumbers');
      await expect(f.vault.connect(f.outsider).finalizeDraw(R0, NUMS, BONUS)).to.be.revertedWithCustomError(f.vault, 'NotSigner');
      await f.vault.connect(f.s1).finalizeDraw(R0, NUMS, BONUS);
      await f.vault.connect(f.s1).finalizeDraw(R0, NUMS, BONUS);                 // 같은 사람이 두 번 눌러도 1표
      expect((await f.vault.drawOf(R0)).finalizedAt).to.equal(0);
      await f.vault.connect(f.s2).finalizeDraw(R0, [3, 15, 22, 31, 38, 45], BONUS);   // 다른 번호 → 확정 안 됨
      expect((await f.vault.drawOf(R0)).finalizedAt).to.equal(0);
      await expect(f.vault.connect(f.s3).finalizeDraw(R0, NUMS, BONUS)).to.emit(f.vault, 'DrawFinalized').withArgs(R0, NUMS, BONUS);
      const d = await f.vault.drawOf(R0);
      expect(d.nums.map(Number)).to.deep.equal(NUMS); expect(d.bonus).to.equal(BONUS);
      await expect(f.vault.connect(f.s2).finalizeDraw(R0, NUMS, BONUS)).to.be.revertedWithCustomError(f.vault, 'AlreadyFinalized');
      await expect(f.vault.connect(f.s2).finalizeDraw(R0, [1, 2, 3, 4, 5, 6], 7)).to.be.revertedWithCustomError(f.vault, 'AlreadyFinalized');   // 확정 후 번호 변경 불가
    });
  });

  describe('지급 루트 · 청구', () => {
    it('재원이 금고에 실제로 들어 있어야 루트가 확정된다', async () => {
      const f = await loadFixture(fixture); await commit(f, R0); await finalize(f, R0);
      const t = mkTree(R0, f.WLD, [[f.alice, 15n * E18], [f.bob, 4n * E18]]);
      const dl = (await time.latest()) + CHALLENGE + MINWIN + 3600;
      await expect(f.vault.connect(f.s1).publishRoot(R0, f.outsider.address, t.root, t.total, dl)).to.be.revertedWithCustomError(f.vault, 'TokenNotAllowed');
      await expect(f.vault.connect(f.s1).publishRoot(R0, f.WLD.target, t.root, t.total, (await time.latest()) + MINWIN)).to.be.revertedWithCustomError(f.vault, 'BadParams');   // 청구 기간이 너무 짧음
      await expect(f.vault.connect(f.s1).publishRoot(R0, f.WLD.target, ethers.ZeroHash, t.total, dl)).to.be.revertedWithCustomError(f.vault, 'BadParams');
      await f.vault.connect(f.s1).publishRoot(R0, f.WLD.target, t.root, t.total, dl);
      await f.WLD.connect(f.treasury).transfer(f.vault.target, BigInt(t.total) - 1n);
      await expect(f.vault.connect(f.s2).publishRoot(R0, f.WLD.target, t.root, t.total, dl)).to.be.revertedWithCustomError(f.vault, 'Underfunded');
      await f.WLD.connect(f.treasury).transfer(f.vault.target, 1n);
      await expect(f.vault.connect(f.s2).publishRoot(R0, f.WLD.target, t.root, t.total, dl)).to.emit(f.vault, 'RootPublished');
      expect(await f.vault.reserved(f.WLD.target)).to.equal(t.total);
      expect(await f.vault.unreserved(f.WLD.target)).to.equal(0);
      await expect(f.vault.connect(f.s3).publishRoot(R0, f.WLD.target, rootOf(9), 1, dl)).to.be.revertedWithCustomError(f.vault, 'RootExists');
    });
    it('번호가 확정되지 않은 회차는 루트를 올릴 수 없다', async () => {
      const f = await loadFixture(fixture); await commit(f, R0);
      await expect(f.vault.connect(f.s1).publishRoot(R0, f.WLD.target, rootOf(1), 1, (await time.latest()) + CHALLENGE + MINWIN + 60)).to.be.revertedWithCustomError(f.vault, 'DrawNotFinalized');
    });
    it('이의기간 뒤 청구 — 대납 가능, 토큰은 리프의 계정으로만, 중복·위조 불가', async () => {
      const f = await loadFixture(fixture); await commit(f, R0); await finalize(f, R0);
      const t = await publish(f, R0, f.WLD, [[f.alice, 15n * E18], [f.bob, 4n * E18], [f.carol, 2n * E18]]);
      await expect(doClaim(f, R0, f.WLD, t, 0)).to.be.revertedWithCustomError(f.vault, 'NotActiveYet');
      await time.increase(CHALLENGE + 1);
      const L = t.leaves[0];
      await expect(f.vault.claim(R0, f.WLD.target, 0, L.account, BigInt(L.amountAtomic) + 1n, L.proof)).to.be.revertedWithCustomError(f.vault, 'InvalidProof');
      await expect(f.vault.claim(R0, f.WLD.target, 0, f.outsider.address, L.amountAtomic, L.proof)).to.be.revertedWithCustomError(f.vault, 'InvalidProof');   // 수령인 바꿔치기
      await expect(f.vault.claim(R0, f.WLD.target, 1, L.account, L.amountAtomic, L.proof)).to.be.revertedWithCustomError(f.vault, 'InvalidProof');
      await expect(f.vault.claim(R0, f.USDT.target, 0, L.account, L.amountAtomic, L.proof)).to.be.revertedWithCustomError(f.vault, 'NoRoot');
      await expect(f.vault.claim(R0 + 1, f.WLD.target, 0, L.account, L.amountAtomic, L.proof)).to.be.revertedWithCustomError(f.vault, 'NoRoot');
      await expect(doClaim(f, R0, f.WLD, t, 0, f.outsider)).to.emit(f.vault, 'Claimed').withArgs(R0, f.WLD.target, 0, f.alice.address, 15n * E18);
      expect(await f.WLD.balanceOf(f.alice.address)).to.equal(15n * E18);     // 제3자가 실행했지만 당첨자가 받는다
      expect(await f.WLD.balanceOf(f.outsider.address)).to.equal(0);
      await expect(doClaim(f, R0, f.WLD, t, 0, f.alice)).to.be.revertedWithCustomError(f.vault, 'AlreadyClaimed');
      await doClaim(f, R0, f.WLD, t, 2, f.carol);
      expect(await f.vault.reserved(f.WLD.target)).to.equal(4n * E18);
      expect(await f.vault.isClaimed(R0, f.WLD.target, 0)).to.equal(true); expect(await f.vault.isClaimed(R0, f.WLD.target, 1)).to.equal(false);
    });
    it('bool을 돌려주지 않는 실제 USDT 형식 토큰도 정상 동작 (6자리)', async () => {
      const f = await loadFixture(fixture);
      const t = await ready(f, R0, f.USDT, [[f.alice, 2n * E6], [f.bob, 2n * E6]]);
      await doClaim(f, R0, f.USDT, t, 1);
      expect(await f.USDT.balanceOf(f.bob.address)).to.equal(2n * E6);
    });
    it('당첨자 300명 — 비트맵 경계를 넘어도 각자 한 번씩만 수령', async () => {
      const f = await loadFixture(fixture);
      const list = Array.from({ length: 300 }, (_, i) => [ethers.Wallet.createRandom().address, 2n * E18]);
      const t = await ready(f, R0, f.WLD, list);
      for (const i of [0, 1, 254, 255, 256, 257, 299]) {
        await doClaim(f, R0, f.WLD, t, i);
        expect(await f.WLD.balanceOf(t.leaves[i].account)).to.equal(2n * E18);
        await expect(doClaim(f, R0, f.WLD, t, i)).to.be.revertedWithCustomError(f.vault, 'AlreadyClaimed');
      }
      expect(await f.vault.isClaimed(R0, f.WLD.target, 255)).to.equal(true); expect(await f.vault.isClaimed(R0, f.WLD.target, 258)).to.equal(false);
      expect(await f.vault.reserved(f.WLD.target)).to.equal(293n * 2n * E18);
    });
  });

  describe('관리자도 당첨금은 못 건드린다', () => {
    it('출금은 예약되지 않은 여유분만, 그것도 2인 승인', async () => {
      const f = await loadFixture(fixture);
      const t = await ready(f, R0, f.WLD, [[f.alice, 15n * E18]], { fundAmount: 20n * E18 });   // 5개 초과 입금
      const salt = ethers.id('w1');
      await expect(f.vault.connect(f.outsider).withdrawUnreserved(f.WLD.target, f.outsider.address, 1, salt)).to.be.revertedWithCustomError(f.vault, 'NotSigner');
      await f.vault.connect(f.s1).withdrawUnreserved(f.WLD.target, f.treasury.address, 6n * E18, salt);
      await expect(f.vault.connect(f.s2).withdrawUnreserved(f.WLD.target, f.treasury.address, 6n * E18, salt)).to.be.revertedWithCustomError(f.vault, 'InsufficientUnreserved');
      // 세 명이 전부 합의해도 예약분은 못 꺼낸다
      const all = ethers.id('all');
      await f.vault.connect(f.s1).withdrawUnreserved(f.WLD.target, f.s1.address, 20n * E18, all);
      await expect(f.vault.connect(f.s2).withdrawUnreserved(f.WLD.target, f.s1.address, 20n * E18, all)).to.be.revertedWithCustomError(f.vault, 'InsufficientUnreserved');
      await expect(f.vault.connect(f.s3).withdrawUnreserved(f.WLD.target, f.s1.address, 20n * E18, all)).to.be.revertedWithCustomError(f.vault, 'InsufficientUnreserved');
      const before = await f.WLD.balanceOf(f.treasury.address), s2 = ethers.id('w2');
      await f.vault.connect(f.s1).withdrawUnreserved(f.WLD.target, f.treasury.address, 5n * E18, s2);
      await expect(f.vault.connect(f.s3).withdrawUnreserved(f.WLD.target, f.treasury.address, 5n * E18, s2)).to.emit(f.vault, 'Withdrawn');
      expect(await f.WLD.balanceOf(f.treasury.address)).to.equal(before + 5n * E18);
      await expect(f.vault.connect(f.s2).withdrawUnreserved(f.WLD.target, f.treasury.address, 5n * E18, s2)).to.be.revertedWithCustomError(f.vault, 'AlreadyExecuted');
      await doClaim(f, R0, f.WLD, t, 0);                                       // 당첨자는 여전히 전액 수령
      expect(await f.WLD.balanceOf(f.alice.address)).to.equal(15n * E18);
    });
    it('루트 취소는 이의기간 안에서만. 지나면 누구도 못 되돌린다', async () => {
      const f = await loadFixture(fixture); await commit(f, R0); await finalize(f, R0);
      const t = await publish(f, R0, f.WLD, [[f.alice, 15n * E18]]);
      await f.vault.connect(f.s1).cancelRoot(R0, f.WLD.target);
      expect((await f.vault.payouts(R0, f.WLD.target)).root).to.equal(t.root);        // 1명만으로는 취소 안 됨
      await expect(f.vault.connect(f.s2).cancelRoot(R0, f.WLD.target)).to.emit(f.vault, 'RootCancelled');
      expect(await f.vault.reserved(f.WLD.target)).to.equal(0);
      // 같은 값으로 다시 올릴 수 있다 (논스가 올라가 이전 승인과 섞이지 않는다)
      await f.vault.connect(f.s1).publishRoot(R0, f.WLD.target, t.root, t.total, t.deadline);
      expect((await f.vault.payouts(R0, f.WLD.target)).root).to.equal(ethers.ZeroHash, '이전 승인이 재사용되면 안 된다');
      await f.vault.connect(f.s3).publishRoot(R0, f.WLD.target, t.root, t.total, t.deadline);
      await time.increase(CHALLENGE + 1);
      await expect(f.vault.connect(f.s1).cancelRoot(R0, f.WLD.target)).to.be.revertedWithCustomError(f.vault, 'ChallengeOver');
      await doClaim(f, R0, f.WLD, t, 0);
    });
    it('총액보다 큰 루트를 올려도 다른 회차 재원은 안전하다', async () => {
      const f = await loadFixture(fixture);
      const good = await ready(f, R0, f.WLD, [[f.alice, 10n * E18]]);
      // 다음 회차: 리프 합계는 30인데 total은 10으로 신고한 불량 루트
      await commit(f, R0 + 1); await finalize(f, R0 + 1);
      const bad = await publish(f, R0 + 1, f.WLD, [[f.bob, 10n * E18], [f.carol, 10n * E18], [f.outsider, 10n * E18]], { total: 10n * E18, fundAmount: 10n * E18 });
      await time.increase(CHALLENGE + 1);
      await doClaim(f, R0 + 1, f.WLD, bad, 0);
      await expect(doClaim(f, R0 + 1, f.WLD, bad, 1)).to.be.revertedWithCustomError(f.vault, 'ExceedsTotal');
      await doClaim(f, R0, f.WLD, good, 0);                                    // 이전 회차 당첨자는 영향 없음
      expect(await f.WLD.balanceOf(f.alice.address)).to.equal(10n * E18);
    });
    it('재진입 공격 토큰 — 이중 수령 불가', async () => {
      const f = await loadFixture(fixture);
      const EVIL = await (await ethers.getContractFactory('ReentrantToken')).deploy();
      await f.vault.connect(f.s1).allowToken(EVIL.target, true, ethers.id('t')); await f.vault.connect(f.s2).allowToken(EVIL.target, true, ethers.id('t'));
      await EVIL.mint(f.treasury.address, 100n * E18);
      const t = await ready(f, R0, EVIL, [[f.alice, 10n * E18], [f.bob, 10n * E18]]);
      await EVIL.arm(f.vault.target, R0, 1, t.leaves[1].account, t.leaves[1].amountAtomic, t.leaves[1].proof);
      await expect(doClaim(f, R0, EVIL, t, 0)).to.be.revertedWithCustomError(f.vault, 'ReentrancyGuardReentrantCall');
      expect(await EVIL.balanceOf(f.alice.address)).to.equal(0); expect(await f.vault.reserved(EVIL.target)).to.equal(20n * E18);
    });
  });

  describe('기한 · 정지', () => {
    it('기한이 지나면 청구 불가, 미청구분은 예약에서 풀려 다음 회차 재원이 된다', async () => {
      const f = await loadFixture(fixture);
      const t = await ready(f, R0, f.WLD, [[f.alice, 15n * E18], [f.bob, 4n * E18]]);
      await doClaim(f, R0, f.WLD, t, 0);
      await expect(f.vault.releaseExpired(R0, f.WLD.target)).to.be.revertedWithCustomError(f.vault, 'NotExpired');
      await time.increaseTo(t.deadline + 1);
      await expect(doClaim(f, R0, f.WLD, t, 1)).to.be.revertedWithCustomError(f.vault, 'Expired');
      await expect(f.vault.connect(f.outsider).releaseExpired(R0, f.WLD.target)).to.emit(f.vault, 'Released').withArgs(R0, f.WLD.target, 4n * E18);
      await expect(f.vault.releaseExpired(R0, f.WLD.target)).to.be.revertedWithCustomError(f.vault, 'AlreadyReleased');
      expect(await f.vault.reserved(f.WLD.target)).to.equal(0); expect(await f.vault.unreserved(f.WLD.target)).to.equal(4n * E18);
      // 풀린 4개가 그대로 다음 회차 루트의 재원으로 인정된다 (추가 입금 없이)
      const r2 = R0 + 14; await commit(f, r2); await finalize(f, r2);
      await publish(f, r2, f.WLD, [[f.carol, 4n * E18]], { fund: false });
      expect(await f.vault.reserved(f.WLD.target)).to.equal(4n * E18);
    });
    it('정지: 서명자 1명이 즉시, 재개는 2명. 정지한 시간만큼 기한이 늘어난다', async () => {
      const f = await loadFixture(fixture);
      const t = await ready(f, R0, f.WLD, [[f.alice, 15n * E18], [f.bob, 4n * E18]]);
      await expect(f.vault.connect(f.outsider).pause()).to.be.revertedWithCustomError(f.vault, 'NotSigner');
      await f.vault.connect(f.s3).pause();
      await expect(f.vault.connect(f.s1).pause()).to.be.revertedWithCustomError(f.vault, 'IsPaused');
      await expect(doClaim(f, R0, f.WLD, t, 0)).to.be.revertedWithCustomError(f.vault, 'IsPaused');
      // 악의적 시나리오: 정지시켜 놓고 원래 기한을 넘긴다
      await time.increaseTo(t.deadline + 10 * 86400);
      await expect(f.vault.releaseExpired(R0, f.WLD.target)).to.be.revertedWithCustomError(f.vault, 'IsPaused');
      await f.vault.connect(f.s1).unpause();
      await expect(doClaim(f, R0, f.WLD, t, 0)).to.be.revertedWithCustomError(f.vault, 'IsPaused');     // 1명으로는 재개 안 됨
      await f.vault.connect(f.s2).unpause();
      await expect(f.vault.releaseExpired(R0, f.WLD.target)).to.be.revertedWithCustomError(f.vault, 'NotExpired');   // 기한이 연장됨
      await doClaim(f, R0, f.WLD, t, 0);                                       // 원래 기한이 지났지만 수령 가능
      expect(await f.WLD.balanceOf(f.alice.address)).to.equal(15n * E18);
      const eff = Number(await f.vault.effectiveDeadline(R0, f.WLD.target));
      expect(eff).to.be.greaterThan(t.deadline + 10 * 86400);
      await time.increaseTo(eff + 1);
      await expect(doClaim(f, R0, f.WLD, t, 1)).to.be.revertedWithCustomError(f.vault, 'Expired');
      await f.vault.releaseExpired(R0, f.WLD.target);
      // 다음 정지는 새 승인이 필요하다 (이전 재개 승인 재사용 불가)
      await f.vault.connect(f.s1).pause();
      await f.vault.connect(f.s1).unpause();
      expect(await f.vault.pausedSince()).to.not.equal(0);
      await expect(f.vault.connect(f.outsider).unpause()).to.be.revertedWithCustomError(f.vault, 'NotSigner');
    });
  });

  describe('서명자 교체', () => {
    it('2인 승인으로 교체, 빠진 서명자의 권한·기존 승인은 무효', async () => {
      const f = await loadFixture(fixture); await commit(f, R0); await time.increaseTo(drawT(f, R0));
      await f.vault.connect(f.s3).finalizeDraw(R0, NUMS, BONUS);                // s3가 먼저 승인해 둔 상태
      await f.vault.connect(f.s1).rotateSigner(f.s3.address, f.outsider.address);
      await expect(f.vault.connect(f.s2).rotateSigner(f.s3.address, f.outsider.address)).to.emit(f.vault, 'SignerRotated');
      expect(await f.vault.isSigner(f.s3.address)).to.equal(false); expect(await f.vault.isSigner(f.outsider.address)).to.equal(true);
      await expect(f.vault.connect(f.s3).pause()).to.be.revertedWithCustomError(f.vault, 'NotSigner');
      await f.vault.connect(f.s1).finalizeDraw(R0, NUMS, BONUS);               // s3(무효) + s1 = 1표 → 미확정
      expect((await f.vault.drawOf(R0)).finalizedAt).to.equal(0);
      await f.vault.connect(f.outsider).finalizeDraw(R0, NUMS, BONUS);         // 새 서명자 + s1 = 2표
      expect((await f.vault.drawOf(R0)).finalizedAt).to.not.equal(0);
      await expect(f.vault.connect(f.s1).rotateSigner(f.s1.address, f.s2.address)).to.be.revertedWithCustomError(f.vault, 'BadParams');
      await f.vault.connect(f.s1).setCommitter(f.alice.address); await f.vault.connect(f.s2).setCommitter(f.alice.address);
      expect(await f.vault.committer()).to.equal(f.alice.address);
    });
  });

  describe('불변식 — 무작위 시나리오', () => {
    it('여러 회차·무작위 청구·만료에서 금고 잔액 ≥ 예약분 = Σ(총액 − 수령)', async () => {
      const f = await loadFixture(fixture);
      let seed = 20261203; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
      const live = [];
      for (let k = 0; k < 6; k++) {
        const r = R0 + k * 6;                                                  // 회차 간격 6주 > 청구 기간이므로 일부는 만료된다
        const list = Array.from({ length: 3 + Math.floor(rnd() * 12) }, () => [ethers.Wallet.createRandom().address, BigInt(1 + Math.floor(rnd() * 40)) * E18]);
        const t = await ready(f, r, f.WLD, list, { fundAmount: undefined });
        live.push({ r, t, got: new Set(), released: false });
        for (const round of live) {
          for (let i = 0; i < round.t.count; i++) {
            if (round.got.has(i) || round.released || rnd() > 0.35) continue;
            if ((await time.latest()) > round.t.deadline) {
              await expect(doClaim(f, round.r, f.WLD, round.t, i)).to.be.revertedWithCustomError(f.vault, 'Expired');
              await f.vault.releaseExpired(round.r, f.WLD.target); round.released = true;
            } else { await doClaim(f, round.r, f.WLD, round.t, i); round.got.add(i); }
          }
        }
        let expectReserved = 0n;
        for (const round of live) if (!round.released) round.t.leaves.forEach(l => { if (!round.got.has(l.index)) expectReserved += BigInt(l.amountAtomic); });
        const reserved = await f.vault.reserved(f.WLD.target), bal = await f.WLD.balanceOf(f.vault.target);
        expect(reserved).to.equal(expectReserved, 'k=' + k);
        expect(bal >= reserved).to.equal(true);
      }
      expect(live.some(x => x.released)).to.equal(true, '만료 경로도 실제로 지나가야 한다');
    });
  });
});

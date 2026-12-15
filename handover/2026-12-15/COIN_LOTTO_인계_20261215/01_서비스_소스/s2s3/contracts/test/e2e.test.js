/**
 * 종단 테스트 — 서버 코드(S2)와 금고 컨트랙트(S3)를 실제 EVM 위에서 처음부터 끝까지 엮는다.
 * 입금 로그는 진짜 체인에서 읽고, 머클 증명은 서버가 만들고, 수령은 컨트랙트가 판정한다.
 */
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time, mine } = require('@nomicfoundation/hardhat-network-helpers');
const S = '../../server/functions/';
const D = require(S + 'src/deposits'), T = require(S + 'src/tickets'), DR = require(S + 'src/draw'), P = require(S + 'src/payouts'), V = require(S + 'src/vault');
const R = require(S + 'src/rounds'), E = require(S + 'src/engine');
const { verifyAuditChain } = require(S + 'src/audit');
const { toAtomic } = require(S + 'src/util');   // 소수점 지급: 코인 문자열 → 체인 최소단위
const { merge } = require(S + 'src/config');
const { FakeDb } = require(S + 'test/fakedb');

const WIN = [3, 15, 22, 31, 38, 44], BONUS = 7, LOSE = [1, 2, 4, 5, 6, 8];
const CHALLENGE = 12 * 3600, MINWIN = 30 * 86400, E18 = 10n ** 18n, E6 = 10n ** 6n;
const OWNER = { uid: 'adm-owner', role: 'owner', email: 'o@x' }, EXEC = { uid: 'adm-exec', role: 'exec', email: 'e@x' }, EXEC2 = { uid: 'adm-exec2', role: 'exec', email: 'e2@x' };
const q = (n) => '0x' + Number(n).toString(16);

describe('종단: 입금 → 응모 → 확정 → 정산 → 금고 수령 / 수동 지급', function () {
  it('전 과정이 서버와 컨트랙트에서 일치한다', async function () {
    const [, s1, s2, s3, committer, treasury, alice, bob, carol, outsider] = await ethers.getSigners();
    const WLD = await (await ethers.getContractFactory('MockERC20')).deploy('Worldcoin', 'WLD', 18);
    const USDT = await (await ethers.getContractFactory('MockUSDT')).deploy();
    const vault = await (await ethers.getContractFactory('CoinLottoVault')).deploy([s1.address, s2.address, s3.address], 2, committer.address, [WLD.target, USDT.target],
      R.BASE_ROUND, R.BASE_DRAW_MS / 1000, R.SALES_CLOSE_LEAD_MS / 1000, 1800, CHALLENGE, MINWIN);
    await WLD.mint(alice.address, 100n * E18); await WLD.mint(carol.address, 100n * E18); await USDT.mint(bob.address, 100n * E6);

    const chain = {
      evmBlockNumber: () => ethers.provider.getBlockNumber(),
      evmGetLogs: (f) => ethers.provider.send('eth_getLogs', [{ address: f.address, topics: f.topics, fromBlock: q(f.fromBlock), toBlock: q(f.toBlock) }]),
      evmGetReceipt: (h) => ethers.provider.send('eth_getTransactionReceipt', [h]),
      evmCall: (to, data) => ethers.provider.send('eth_call', [{ to, data }, 'latest'])
    };
    const clock = { t: 0 };
    const ctx = {
      db: new FakeDb(), chain, now: () => clock.t, secrets: { serialSalt: 'e2e-salt-0123456789abcdef' }, official: async () => ({ ok: false }),
      cfg: merge({ treasuryEvm: treasury.address.toLowerCase(), vaultAddress: String(vault.target).toLowerCase(), evmConfirmations: 5, evmInitialLookback: 5000,
        tokens: { WLD: { chain: 'evm', address: String(WLD.target).toLowerCase(), decimals: 18 }, USDT: { chain: 'evm', address: String(USDT.target).toLowerCase(), decimals: 6 }, XRP: { chain: 'xrpl', decimals: 6 } } }),
      committerSigner: committer
    };
    ctx.vaultReader = V.makeVaultReader(chain, ctx.cfg.vaultAddress);
    for (const a of [OWNER, EXEC, EXEC2]) await ctx.db.ref('cl/admins/' + a.uid).set({ role: a.role, email: a.email });   // 관리자 명부
    const sync = async () => { clock.t = (await time.latest()) * 1000; };
    const goto = async (ms) => { await time.increaseTo(Math.ceil(ms / 1000)); await sync(); };
    await sync();
    const round = R.nextDrawRound(clock.t) + 1;
    await goto(R.drawTimeMs(round - 1) + 3600e3);             // 직전 추첨 1시간 뒤 = 이번 회차 판매가 막 열린 시점
    expect(R.saleRound(clock.t)).to.equal(round);

    // ── 1. 지갑 등록(서명) + 실제 토큰 전송 ──
    await D.registerWallet(ctx, 'uid-alice', { address: alice.address, signature: await alice.signMessage(D.walletMessage('uid-alice', alice.address)) });
    await D.registerWallet(ctx, 'uid-bob', { address: bob.address, signature: await bob.signMessage(D.walletMessage('uid-bob', bob.address)) });
    await WLD.connect(alice).transfer(treasury.address, 44n * E18);
    await USDT.connect(bob).transfer(treasury.address, 6n * E6);
    await WLD.connect(carol).transfer(treasury.address, 3n * E18);               // 미등록 지갑(거래소 출금 가정)
    await mine(6); await sync();
    const sc = await D.scanEvm(ctx);
    expect(sc.found).to.equal(3); expect(sc.credited).to.equal(2); expect(sc.unmatched).to.equal(1);
    const um = await D.listUnmatched(ctx, EXEC);
    await D.assignDeposit(ctx, EXEC, { depositId: um[0].id, uid: 'uid-carol', memo: '거래소 출금 내역 확인 완료' });

    // ── 2. 번호 제출 ──
    const ea = await T.myEntries(ctx, 'uid-alice'), eb = await T.myEntries(ctx, 'uid-bob'), ec = await T.myEntries(ctx, 'uid-carol');
    expect([ea.length, eb.length, ec.length]).to.deep.equal([44, 6, 3]);
    const picksA = [WIN, [3, 15, 22, 31, 38, 7], [3, 15, 22, 31, 38, 45], [3, 15, 22, 31, 1, 2]];
    for (let i = 0; i < ea.length; i++) expect((await T.submitNumbers(ctx, 'uid-alice', { entryId: ea[i].entryId, nums: picksA[i] || LOSE })).round).to.equal(round);
    await T.submitNumbers(ctx, 'uid-bob', { entryId: eb[0].entryId, nums: [3, 15, 22, 31, 9, 10] });
    for (let i = 1; i < eb.length; i++) await T.submitNumbers(ctx, 'uid-bob', { entryId: eb[i].entryId, nums: LOSE });
    await T.submitNumbers(ctx, 'uid-carol', { entryId: ec[0].entryId, nums: [3, 15, 22, 44, 11, 12] });
    for (let i = 1; i < ec.length; i++) await T.submitNumbers(ctx, 'uid-carol', { entryId: ec[i].entryId, nums: LOSE });

    // ── 3. 마감 → 응모 확정(서버) → 온체인 커밋 ──
    await goto(R.cutoffMs(round) + DR.COMMIT_GRACE_MS + 1000);
    const commit = await DR.commitRound(ctx, round);
    expect(commit.count).to.equal(53);
    await V.sendCommit(ctx, round);
    const oc = await vault.commits(round);
    expect(oc.root).to.equal(commit.root); expect(Number(oc.count)).to.equal(53);
    expect((await V.sendCommit(ctx, round)).already).to.equal(true);

    // ── 4. 추첨 → 서버 2인 제출·자동 정산 + 온체인 2인 확정 ──
    await goto(R.drawTimeMs(round));
    await DR.submitDrawNumbers(ctx, EXEC, { round, nums: WIN, bonus: BONUS });
    const st = await DR.submitDrawNumbers(ctx, OWNER, { round, nums: WIN, bonus: BONUS });
    expect(st.finalized).to.equal(true); expect(st.winnerCount).to.equal(6);
    for (const c of E.COINS) { const u = st.byCoin[c].units; expect(u.entries + u.carryIn).to.equal(u.paidTotal + u.carryOut + u.operatingNet); }   // 소수점 지급: 최소단위로 보존 검사
    await vault.connect(s1).finalizeDraw(round, st.nums, st.bonus); await vault.connect(s2).finalizeDraw(round, st.nums, st.bonus);

    // ── 5. 금고 루트 준비 → 입금 → 2인 게시 ──
    const vw = await V.prepareVaultRound(ctx, EXEC, { round, coin: 'WLD' });
    const vu = await V.prepareVaultRound(ctx, EXEC, { round, coin: 'USDT' });
    expect(vw.count).to.equal(4, 'alice의 4건만 금고로 (carol은 주소 미검증 → 수동 경로)'); expect(vu.count).to.equal(1);
    expect((await V.prepareVaultRound(ctx, EXEC, { round, coin: 'WLD' })).root).to.equal(vw.root, '다시 실행해도 같은 루트');
    let vs = await V.vaultStatus(ctx, EXEC, { round });
    expect(vs.coins.WLD.fundingShortfall).to.equal(vw.total); expect(vs.coins.WLD.published).to.equal(false);
    await WLD.connect(treasury).transfer(vault.target, vw.total); await USDT.connect(treasury).transfer(vault.target, vu.total);
    for (const s of [s1, s2]) { await vault.connect(s).publishRoot(round, WLD.target, vw.root, vw.total, vw.deadlineSec); await vault.connect(s).publishRoot(round, USDT.target, vu.root, vu.total, vu.deadlineSec); }
    vs = await V.vaultStatus(ctx, EXEC, { round });
    expect(vs.coins.WLD.published).to.equal(true); expect(vs.coins.WLD.rootMatches).to.equal(true); expect(vs.coins.USDT.rootMatches).to.equal(true);

    // 금고로 넘긴 건은 수동 경로가 전부 막힌다 (이중 지급 방지)
    const all = Object.values(ctx.db.dump('cl/payouts'));
    const a1 = all.find(p => p.uid === 'uid-alice' && p.rank === 1), b4 = all.find(p => p.uid === 'uid-bob'), c4 = all.find(p => p.uid === 'uid-carol');
    expect(a1.channel).to.equal('vault'); expect(c4.channel).to.equal('manual');
    let err; try { await P.claimPayout(ctx, 'uid-alice', { serial: a1.serial }); } catch (e) { err = e; }
    expect(err && err.message).to.match(/온체인 금고/);
    err = null; try { await P.registerClaim(ctx, EXEC, { payoutId: a1.id, address: outsider.address, memo: '전화 확인했다고 주장' }); } catch (e) { err = e; }
    expect(err && err.message).to.match(/온체인 금고/);

    // ── 6. 이의기간 뒤 금고 수령 (서버가 만든 증명으로) ──
    const pr = await V.myVaultProof(ctx, 'uid-alice', { payoutId: a1.id });
    let reverted = false; try { await vault.connect(outsider).claim(pr.round, pr.token, pr.index, pr.account, pr.amount, pr.proof); } catch (e) { reverted = true; }
    expect(reverted).to.equal(true, '이의기간 중에는 수령 불가');
    await time.increase(CHALLENGE + 1); await sync();
    const before = await WLD.balanceOf(alice.address);
    await vault.connect(outsider).claim(pr.round, pr.token, pr.index, pr.account, pr.amount, pr.proof);      // 가스는 제3자가 대납
    expect((await WLD.balanceOf(alice.address)) - before).to.equal(BigInt(toAtomic(a1.amount, 18)));
    const pb = await V.myVaultProof(ctx, 'uid-bob', { payoutId: b4.id });
    await vault.connect(bob).claim(pb.round, pb.token, pb.index, pb.account, pb.amount, pb.proof);
    await mine(6); await sync();
    const sv = await V.syncVault(ctx);
    expect(sv.paid).to.equal(2);
    expect(ctx.db.dump('cl/payouts/' + a1.id).status).to.equal('paid'); expect(ctx.db.dump('cl/payouts/' + a1.id).paidBy).to.equal('vault');
    expect((await P.checkWin(ctx, { serial: b4.serial })).status).to.equal('paid');
    expect((await V.syncVault(ctx)).paid).to.equal(0, '같은 이벤트를 두 번 반영하지 않는다');

    // ── 7. 수동 경로(carol): 청구 → 승인 → 실제 송금 → 서버가 영수증으로 검증 ──
    await P.registerClaim(ctx, EXEC, { payoutId: c4.id, address: carol.address, memo: '시리얼·거래소 출금내역 대조 완료' });
    await P.approvePayout(ctx, EXEC2, { payoutId: c4.id });
    const wrong = await WLD.connect(treasury).transfer(outsider.address, BigInt(toAtomic(c4.amount, 18)));            // 엉뚱한 주소로 보낸 송금
    const right = await WLD.connect(treasury).transfer(carol.address, BigInt(toAtomic(c4.amount, 18)));
    err = null; try { await P.finalizePayout(ctx, OWNER, { payoutId: c4.id, txHash: right.hash }); } catch (e) { err = e; }
    expect(err && err.message).to.match(/확인 수/);
    await mine(6); await sync();
    err = null; try { await P.finalizePayout(ctx, OWNER, { payoutId: c4.id, txHash: wrong.hash }); } catch (e) { err = e; }
    expect(err && err.message).to.match(/해당 지급이 없습니다/);
    const fin = await P.finalizePayout(ctx, OWNER, { payoutId: c4.id, txHash: right.hash });
    expect(fin.status).to.equal('paid');

    // ── 8. 기한 경과 → 온체인 해제 → 서버 만료·이월 ──
    const unclaimed = all.filter(p => p.uid === 'uid-alice' && p.rank !== 1);
    await goto(vw.deadlineSec * 1000 + 2000);
    expect((await P.expireClaims(ctx)).expired).to.equal(0, '금고 건은 서버가 임의로 만료시키지 않는다');
    await vault.connect(outsider).releaseExpired(round, WLD.target);
    await mine(6); await sync();
    const sx = await V.syncVault(ctx);
    expect(sx.expired).to.equal(3);
    const carry = await DR.carryBalances(ctx);
    const unclaimedUnits = unclaimed.reduce((s, p) => s + p.amountUnits, 0);   // 장부는 최소단위 정수 (WLD 0.0001)
    expect(carry.WLD).to.equal(st.byCoin.WLD.units.carryOut + unclaimedUnits);
    expect(await vault.reserved(WLD.target)).to.equal(0);
    expect(await vault.unreserved(WLD.target)).to.equal(BigInt(unclaimedUnits) * (E18 / 10000n), '미청구분이 금고에 여유분으로 남아 다음 회차 재원이 된다');
    expect((await verifyAuditChain(ctx)).ok).to.equal(true);
  });
});

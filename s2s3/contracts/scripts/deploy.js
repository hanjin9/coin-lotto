/**
 * CoinLottoVault 배포
 *   SIGNERS=0xA,0xB,0xC QUORUM=2 COMMITTER=0xD DEPLOYER_KEY=0x... npx hardhat run scripts/deploy.js --network optimism
 * 일정 상수는 서버(functions/src/rounds.js)와 반드시 같아야 한다 — 여기서 그 파일을 직접 읽어 맞춘다.
 */
const fs = require('fs');
const path = require('path');
const hre = require('hardhat');
const R = require('../../server/functions/src/rounds');
const { DEFAULTS } = require('../../server/functions/src/config');

async function main() {
  const { ethers, network } = hre;
  const signers = (process.env.SIGNERS || '').split(',').map(s => s.trim()).filter(Boolean).map(a => ethers.getAddress(a));
  const quorum = Number(process.env.QUORUM || 2);
  if (signers.length < 2) throw new Error('SIGNERS에 서명자 주소를 2개 이상(권장 3개) 쉼표로 넣으세요');
  if (new Set(signers.map(s => s.toLowerCase())).size !== signers.length) throw new Error('SIGNERS에 중복 주소가 있습니다');
  const committer = ethers.getAddress(process.env.COMMITTER || signers[0]);
  const wld = ethers.getAddress(process.env.WLD_ADDRESS || DEFAULTS.tokens.WLD.address);
  const usdt = ethers.getAddress(process.env.USDT_ADDRESS || DEFAULTS.tokens.USDT.address);
  const args = [
    signers, quorum, committer, [wld, usdt],
    R.BASE_ROUND, Math.floor(R.BASE_DRAW_MS / 1000), Math.floor(R.SALES_CLOSE_LEAD_MS / 1000),
    Number(process.env.COMMIT_MARGIN || 30 * 60),          // 추첨 30분 전까지 응모 확정
    Number(process.env.CHALLENGE_PERIOD || 12 * 3600),     // 루트 게시 후 12시간 이의기간
    Number(process.env.MIN_CLAIM_WINDOW || 30 * 86400)     // 청구 기간 최소 30일 보장
  ];
  const [deployer] = await ethers.getSigners();
  console.log('네트워크:', network.name, '| 배포 계정:', deployer.address);
  console.log('서명자:', signers.join(', '), '| 정족수:', quorum, '| 커미터:', committer);
  console.log('토큰: WLD', wld, '/ USDT', usdt);
  const vault = await (await ethers.getContractFactory('CoinLottoVault')).deploy(...args);
  await vault.waitForDeployment();
  const address = await vault.getAddress();
  console.log('\n✔ CoinLottoVault 배포 완료:', address);
  const out = { network: network.name, chainId: Number((await ethers.provider.getNetwork()).chainId), address, args, deployedAt: new Date().toISOString(), deployer: deployer.address };
  const dir = path.join(__dirname, '..', 'deployments'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, network.name + '.json'), JSON.stringify(out, null, 2));
  console.log('기록: deployments/' + network.name + '.json');
  console.log('\n다음 단계: 관리자 콘솔 → 설정 → 금고 주소에 위 주소를 입력하세요.');
}
main().catch((e) => { console.error(e); process.exit(1); });

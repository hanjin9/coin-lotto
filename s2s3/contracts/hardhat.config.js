require('@nomicfoundation/hardhat-ethers');
require('@nomicfoundation/hardhat-chai-matchers');
const path = require('path');
const { subtask } = require('hardhat/config');
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require('hardhat/builtin-tasks/task-names');

// 컴파일러를 인터넷에서 내려받지 않고 npm에 고정된 solc 0.8.24를 쓴다 → 누가 빌드해도 같은 바이트코드
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  if (args.solcVersion === '0.8.24') {
    return { compilerPath: path.join(__dirname, 'node_modules/solc/soljson.js'), isSolcJs: true, version: '0.8.24', longVersion: '0.8.24+commit.e11b9ed9' };
  }
  return runSuper();
});

const accounts = process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [];
module.exports = {
  solidity: { version: '0.8.24', settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris' } },
  networks: {
    hardhat: { allowUnlimitedContractSize: false },
    opSepolia: { url: process.env.OP_SEPOLIA_RPC_URL || 'https://sepolia.optimism.io', chainId: 11155420, accounts },
    optimism: { url: process.env.OP_RPC_URL || 'https://mainnet.optimism.io', chainId: 10, accounts }
  },
  mocha: { timeout: 120000 }
};

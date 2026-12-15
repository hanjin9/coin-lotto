// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev 테스트용 표준 토큰 (WLD 역할, 18자리)
contract MockERC20 is ERC20 {
    uint8 private immutable _dec;
    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) { _dec = d; }
    function decimals() public view override returns (uint8) { return _dec; }
    function mint(address to, uint256 a) external { _mint(to, a); }
}

/// @dev 테스트용 비표준 토큰 — 실제 USDT처럼 transfer가 bool을 돌려주지 않는다 (6자리)
contract MockUSDT {
    string public constant name = "Tether USD";
    string public constant symbol = "USDT";
    uint8 public constant decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);
    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; emit Transfer(address(0), to, a); }
    function transfer(address to, uint256 a) external { require(balanceOf[msg.sender] >= a, "bal"); balanceOf[msg.sender] -= a; balanceOf[to] += a; emit Transfer(msg.sender, to, a); }
    function approve(address s, uint256 a) external { allowance[msg.sender][s] = a; }
    function transferFrom(address f, address to, uint256 a) external { require(balanceOf[f] >= a && allowance[f][msg.sender] >= a, "bal"); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; emit Transfer(f, to, a); }
}

interface IVault { function claim(uint32 round, address token, uint256 index, address account, uint256 amount, bytes32[] calldata proof) external; }

/// @dev 재진입 공격 토큰 — transfer 도중 금고의 claim을 다시 호출한다
contract ReentrantToken is ERC20 {
    IVault public vault; bool public armed;
    uint32 r; uint256 idx; address acct; uint256 amt; bytes32[] prf;
    constructor() ERC20("Evil", "EVL") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
    function arm(IVault v, uint32 r_, uint256 i_, address a_, uint256 m_, bytes32[] calldata p_) external { vault = v; r = r_; idx = i_; acct = a_; amt = m_; prf = p_; armed = true; }
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (armed && from == address(vault)) { armed = false; vault.claim(r, address(this), idx, acct, amt, prf); }
    }
}

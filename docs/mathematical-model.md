# Formal Mathematical Model and Complexity Specification of DecentraWill Smart Contracts

This document provides a rigorous mathematical specification of the smart contract system in DecentraWill, formalizing its state spaces, transition functions, algebraic invariants, and operational semantics. Furthermore, it incorporates the formal computational complexity analysis explaining why the system resides strictly within **$\text{P}$ (Deterministic Polynomial Time)** and is neither **NP-Complete** nor **NP-Hard**.

---

## 1. Mathematical Notation and Primitive Domains

We define the primary mathematical domains corresponding to the Ethereum Virtual Machine (EVM) types and system primitives:

| Symbol | Mathematical Definition | EVM Representation |
| :--- | :--- | :--- |
| $\mathbb{H}$ | $\{0, 1\}^{256} \cong \mathbb{Z}_{2^{256}}$ | `bytes32` (Cryptographic Hashes & IDs) |
| $\mathbb{A}$ | $\{0, 1\}^{160} \cong \mathbb{Z}_{2^{160}}$ | `address` (20-byte Account Addresses) |
| $\mathbb{T}$ | $\mathbb{N}_0$ | `uint256` (Unix Timestamps in seconds) |
| $\mathbb{V}$ | $\mathbb{N}_0 = \{0, 1, 2, \dots, 2^{256}-1\}$ | `uint256` (Token Values / Wei / Quantities) |
| $\mathbb{B}$ | $\{\text{true}, \text{false}\} \cong \{1, 0\}$ | `bool` |
| $\mathbb{S}$ | $\bigcup_{k=0}^{\infty} \{0, 1\}^{8k}$ | `string` / dynamic `bytes` |
| $\bot$ | Revert state / undefined null mapping | Transaction reversion |

### Finite Enumerations

1. **Will States** ($\mathcal{S}_{\text{will}}$):
   $$\mathcal{S}_{\text{will}} = \{\text{DRAFT}, \text{ACTIVE}, \text{SUPERSEDED}, \text{ACTIVATION\_PENDING}, \text{RELEASED}, \text{CLOSED}, \text{ARCHIVED}\}$$
2. **Attestation Types** ($\mathcal{T}_{\text{attest}}$):
   $$\mathcal{T}_{\text{attest}} = \{\text{ADVOCATE}, \text{WITNESS}, \text{EXECUTOR}, \text{TESTATOR}\}$$
3. **Asset Types** ($\mathcal{T}_{\text{asset}}$):
   $$\mathcal{T}_{\text{asset}} = \{\text{NATIVE\_ETH}, \text{ERC20}, \text{ERC721}, \text{ERC1155}, \text{CUSTOM}\}$$
4. **Governance Proposal States** ($\mathcal{S}_{\text{gov}}$):
   $$\mathcal{S}_{\text{gov}} = \{\text{PENDING}, \text{PASSED}, \text{REJECTED}, \text{EXECUTED}\}$$
5. **Transfer States** ($\mathcal{S}_{\text{trans}}$):
   $$\mathcal{S}_{\text{trans}} = \{\text{SUBMITTED}, \text{EXECUTED}, \text{CANCELLED}\}$$

---

## 2. Composite System State Space ($\Sigma$)

The DecentraWill on-chain state $\Sigma$ is the Cartesian product of the individual state spaces of its six core contracts:

$$\Sigma = \Sigma_{\text{Will}} \times \Sigma_{\text{Anchor}} \times \Sigma_{\text{Attest}} \times \Sigma_{\text{Asset}} \times \Sigma_{\text{Gov}} \times \Sigma_{\text{Transfer}}$$

An overarching transaction execution is a state transition function:
$$\delta: \Sigma \times \mathcal{I} \to \Sigma \cup \{\bot\}$$
where $\mathcal{I}$ denotes the transaction invocation context $(\text{sender} \in \mathbb{A}, \text{value} \in \mathbb{V}, \text{timestamp} \in \mathbb{T}, \text{calldata})$.

---

## 3. Formal Model of Core Contracts

### 3.1. `WillRegistry` ([WillRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/WillRegistry.sol))

#### State Definition
$$\Sigma_{\text{Will}} = \langle \text{owner} \in \mathbb{A}, W: \mathbb{H} \to \mathcal{R}_{\text{will}} \cup \{\bot\}, \alpha: \mathbb{H} \to \mathbb{H} \cup \{0\} \rangle$$
where a will record $r \in \mathcal{R}_{\text{will}}$ is a 6-tuple:
$$r = (\text{estateHash} \in \mathbb{H}, \text{versionRef} \in \mathbb{S}, \text{documentHash} \in \mathbb{H}, \text{state} \in \mathcal{S}_{\text{will}}, \text{timestamp} \in \mathbb{T}, \text{registeredBy} \in \mathbb{A})$$
and $\alpha$ maps an `estateHash` to its currently designated active `versionHash`.

#### Operational Transition Rules

##### 1. Will Registration:
$$\delta_{\text{regWill}}(\sigma, v, e, \text{vRef}, d) = \sigma'$$
**Preconditions (Guards):**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.W(v) = \bot \iff \sigma.W(v).\text{timestamp} = 0$

**State Effect ($\sigma \to \sigma'$):**
1. **Supersession Cascade:**
   $$\text{prev} = \sigma.\alpha(e)$$
   $$\text{If } \text{prev} \neq 0 \implies \sigma'.W(\text{prev}).\text{state} = \text{SUPERSEDED}$$
2. **New Will Instantiation:**
   $$\sigma'.W(v) = (e, \text{vRef}, d, \text{ACTIVE}, \text{block.timestamp}, \text{msg.sender})$$
3. **Active Pointer Update:**
   $$\sigma'.\alpha(e) = v$$

##### 2. State Mutation:
$$\delta_{\text{updateWill}}(\sigma, v, s') = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.W(v) \neq \bot \iff \sigma.W(v).\text{timestamp} > 0$

**State Effect:**
$$\sigma'.W(v).\text{state} = s'$$

#### Formal Invariants ($\mathcal{I}_{\text{Will}}$)
- **Invariant 3.1.1 (Uniqueness of Active Version per Estate):**
  $$\forall e \in \mathbb{H}, \quad |\{ v \in \text{dom}(W) \mid W(v).\text{estateHash} = e \land W(v).\text{state} = \text{ACTIVE} \}| \le 1$$
- **Invariant 3.1.2 (Strict Monotonic Immutability of History):**
  $$\forall v \in \mathbb{H}, \quad \sigma.W(v).\text{timestamp} > 0 \implies \sigma'.W(v).\text{timestamp} = \sigma.W(v).\text{timestamp}$$

---

### 3.2. `IntegrityAnchor` ([IntegrityAnchor.sol](file:///home/attacker/Desktop/decentraWill/contracts/IntegrityAnchor.sol))

#### State Definition
$$\Sigma_{\text{Anchor}} = \langle \text{owner} \in \mathbb{A}, \Lambda: \mathbb{H} \to \mathcal{R}_{\text{anchor}} \cup \{\bot\} \rangle$$
where an anchor entry $a \in \mathcal{R}_{\text{anchor}}$ is defined as:
$$a = (\text{docHash} \in \mathbb{H}, \text{versionRef} \in \mathbb{S}, \text{timestamp} \in \mathbb{T}, \text{anchoredBy} \in \mathbb{A})$$

#### Operational Transition Rules
$$\delta_{\text{anchor}}(\sigma, d, \text{vRef}) = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.\Lambda(d) = \bot \iff \sigma.\Lambda(d).\text{timestamp} = 0$

**State Effect:**
$$\sigma'.\Lambda(d) = (d, \text{vRef}, \text{block.timestamp}, \text{msg.sender})$$

#### Formal Invariants ($\mathcal{I}_{\text{Anchor}}$)
- **Invariant 3.2.1 (Write-Once Immutability):**
  $$\forall d \in \mathbb{H}, \quad \sigma.\Lambda(d) \neq \bot \implies \sigma'.\Lambda(d) = \sigma.\Lambda(d) \quad (\text{Permanent Persistence})$$

---

### 3.3. `AttestationRegistry` ([AttestationRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/AttestationRegistry.sol))

#### State Definition
$$\Sigma_{\text{Attest}} = \langle \text{owner} \in \mathbb{A}, \Gamma: \mathbb{H} \to \mathcal{R}_{\text{attest}} \cup \{\bot\} \rangle$$
where an attestation record $\gamma \in \mathcal{R}_{\text{attest}}$ is:
$$\gamma = (\text{versionHash} \in \mathbb{H}, \text{attestor} \in \mathbb{A}, \text{attestationType} \in \mathcal{T}_{\text{attest}}, \text{signatureHash} \in \mathbb{H}, \text{timestamp} \in \mathbb{T})$$

#### Key Derivation Map ($f_{\text{attest}}$)
The composite key mapping is an injection $f_{\text{attest}}: \mathbb{H} \times \mathbb{A} \times \mathcal{T}_{\text{attest}} \to \mathbb{H}$:
$$f_{\text{attest}}(v, a, \tau) = \text{keccak256}(\text{encodePacked}(v, a, \tau))$$

#### Operational Transition Rules
$$\delta_{\text{recAttest}}(\sigma, v, a, \tau, s) = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. Let $k = f_{\text{attest}}(v, a, \tau)$; require $\sigma.\Gamma(k) = \bot \iff \sigma.\Gamma(k).\text{timestamp} = 0$

**State Effect:**
$$\sigma'.\Gamma(k) = (v, a, \tau, s, \text{block.timestamp})$$

#### Formal Invariants ($\mathcal{I}_{\text{Attest}}$)
- **Invariant 3.3.1 (Role and Identity Non-Duplication):**
  $$\forall (v, a, \tau) \in \mathbb{H} \times \mathbb{A} \times \mathcal{T}_{\text{attest}}, \quad |\{\gamma \in \text{range}(\Gamma) \mid \gamma = (v, a, \tau, *, *)\}| \le 1$$

---

### 3.4. `AssetRegistry` ([AssetRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/AssetRegistry.sol))

#### State Definition
$$\Sigma_{\text{Asset}} = \langle \text{owner} \in \mathbb{A}, \Omega: \mathbb{H} \to \mathcal{R}_{\text{asset}} \cup \{\bot\} \rangle$$
where $\rho \in \mathcal{R}_{\text{asset}}$ is:
$$\rho = (\text{estateHash} \in \mathbb{H}, \text{assetType} \in \mathcal{T}_{\text{asset}}, \text{tokenAddress} \in \mathbb{A}, \text{tokenId} \in \mathbb{V}, \text{metadataHash} \in \mathbb{H}, \text{registeredAt} \in \mathbb{T})$$

#### Operational Transition Rules
$$\delta_{\text{regAsset}}(\sigma, h, e, t, \text{addr}, \text{id}, m) = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.\Omega(h) = \bot \iff \sigma.\Omega(h).\text{registeredAt} = 0$

**State Effect:**
$$\sigma'.\Omega(h) = (e, t, \text{addr}, \text{id}, m, \text{block.timestamp})$$

#### Formal Invariants ($\mathcal{I}_{\text{Asset}}$)
- **Invariant 3.4.1 (Asset Identification Collision Resistance):**
  $$\forall h \in \mathbb{H}, \quad \sigma.\Omega(h) \neq \bot \implies \text{No re-registration permitted}$$

---

### 3.5. `GovernanceRegistry` ([GovernanceRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/GovernanceRegistry.sol))

#### State Definition
$$\Sigma_{\text{Gov}} = \langle \text{owner} \in \mathbb{A}, \Pi: \mathbb{H} \to \mathcal{R}_{\text{gov}} \cup \{\bot\} \rangle$$
where $\pi \in \mathcal{R}_{\text{gov}}$ is:
$$\pi = (\text{proposalHash} \in \mathbb{H}, \text{estateHash} \in \mathbb{H}, \text{state} \in \mathcal{S}_{\text{gov}}, v_{\text{for}} \in \mathbb{N}_{\le 2^{32}-1}, v_{\text{against}} \in \mathbb{N}_{\le 2^{32}-1}, t_{\text{conc}} \in \mathbb{T}, \text{resHash} \in \mathbb{H})$$

#### Operational Transition Rules
$$\delta_{\text{recProp}}(\sigma, p, e, s, v_f, v_a, r) = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.\Pi(p) = \bot \iff \sigma.\Pi(p).t_{\text{conc}} = 0$

**State Effect:**
$$\sigma'.\Pi(p) = (p, e, s, v_f, v_a, \text{block.timestamp}, r)$$

#### Formal Invariants ($\mathcal{I}_{\text{Gov}}$)
- **Invariant 3.5.1 (Deterministic Finality):**
  A resolved governance decision cannot be recalculated or overwritten once anchored:
  $$\forall p \in \mathbb{H}, \quad \sigma.\Pi(p) \neq \bot \implies \sigma'.\Pi(p) = \sigma.\Pi(p)$$

---

### 3.6. `AssetTransferManager` ([AssetTransferManager.sol](file:///home/attacker/Desktop/decentraWill/contracts/AssetTransferManager.sol))

#### State Definition
$$\Sigma_{\text{Transfer}} = \langle \text{owner} \in \mathbb{A}, \Xi: \mathbb{H} \to \mathcal{R}_{\text{transfer}} \cup \{\bot\}, E: \mathbb{H} \to \mathbb{B}, B \in \mathbb{V} \rangle$$
where $B = \text{balance}(\text{address}(ATM))$, and $\tau \in \mathcal{R}_{\text{transfer}}$ is:
$$\tau = (\text{transferCaseHash} \in \mathbb{H}, \text{token} \in \mathbb{A}, \text{from} \in \mathbb{A}, \text{to} \in \mathbb{A}, \text{amount} \in \mathbb{V}, \text{state} \in \mathcal{S}_{\text{trans}}, \text{timestamp} \in \mathbb{T})$$

#### Operational Transition Rules

##### 1. Execute Native ETH Transfer:
$$\delta_{\text{nativeTransfer}}(\sigma, c, \text{to}, a) = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.E(c) = \text{false}$ (Replay protection)
3. $\sigma.B \ge a$ (Solvency condition)

**State Effect:**
1. $\sigma'.E(c) = \text{true}$
2. $\sigma'.\Xi(c) = (c, 0, \text{address}(ATM), \text{to}, a, \text{EXECUTED}, \text{block.timestamp})$
3. $\sigma'.B = \sigma.B - a$
4. $\text{Recipient receives } a \text{ Wei via } \text{call}\{value: a\}()$

##### 2. Record Token Transfer Execution:
$$\delta_{\text{recTransfer}}(\sigma, c, t, \text{from}, \text{to}, a) = \sigma'$$
**Preconditions:**
1. $\text{msg.sender} = \sigma.\text{owner}$
2. $\sigma.E(c) = \text{false}$

**State Effect:**
1. $\sigma'.E(c) = \text{true}$
2. $\sigma'.\Xi(c) = (c, t, \text{from}, \text{to}, a, \text{EXECUTED}, \text{block.timestamp})$

#### Formal Invariants ($\mathcal{I}_{\text{Transfer}}$)
- **Invariant 3.6.1 (Strict Replay Resistance):**
  $$\forall c \in \mathbb{H}, \quad \sigma.E(c) = \text{true} \implies \delta(*, c, *) = \bot$$
- **Invariant 3.6.2 (Conservation of Native Funds):**
  $$B_t + \sum_{c \in \text{dom}(\Xi), \Xi(c).\text{token}=0} \Xi(c).\text{amount} = \sum \text{Deposits Received}$$

---

## 4. End-to-End System Automaton (Inter-Contract Composition)

The system enforces a sequence of state transformations across the estate lifecycle:

```mermaid
stateDiagram-v2
    [*] --> DRAFT : AssetRegistry & Will Creation
    DRAFT --> VERIFIED : AttestationRegistry (Witness & Advocate sigs)
    VERIFIED --> ACTIVE : WillRegistry.registerWill() & IntegrityAnchor
    ACTIVE --> SUPERSEDED : Newer registerWill() for same estateHash
    ACTIVE --> ACTIVATION_PENDING : Activation Claim Filed + Decease Anchor
    ACTIVATION_PENDING --> RELEASED : GovernanceRegistry quorum passed
    RELEASED --> EXECUTED : AssetTransferManager payouts
    EXECUTED --> CLOSED : Estate closed
    CLOSED --> ARCHIVED : Will archived
```

---

## 5. Computational Complexity Analysis (Problem Type Classification)

### 5.1. Formal Classification: Class $\text{P}$

**Theorem 1:** *The entire DecentraWill smart contract suite and its operational verification framework belong to the complexity class $\text{P}$ (Deterministic Polynomial Time).*

**Proof:**
1. **State Access:** EVM key-value storage (`mapping(bytes32 => Record)`) employs Keccak-256 hash tables with $O(1)$ lookup and insertion time.
2. **Transition Functions:** Each transaction execution in [WillRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/WillRegistry.sol), [IntegrityAnchor.sol](file:///home/attacker/Desktop/decentraWill/contracts/IntegrityAnchor.sol), [AttestationRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/AttestationRegistry.sol), [AssetRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/AssetRegistry.sol), [GovernanceRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/GovernanceRegistry.sol), and [AssetTransferManager.sol](file:///home/attacker/Desktop/decentraWill/contracts/AssetTransferManager.sol) executes a bounded, finite set of operations (at most 2 storage reads, 2 storage writes, 1 hashing operation, and 1 event emission).
3. **Worst-Case Time Complexity:**
   $$T(\text{transaction}) = O(1)$$
4. **Off-Chain Verification:** In the backend ([assets.service.ts](file:///home/attacker/Desktop/decentraWill/backend/src/modules/assets/assets.service.ts), [inheritance.service.ts](file:///home/attacker/Desktop/decentraWill/backend/src/modules/inheritance/inheritance.service.ts)), verifying allocations over $N$ beneficiaries requires computing $\sum_{i=1}^N w_i \le 100\%$, which runs in deterministic $O(N)$ arithmetic time.
5. Therefore, the problem is solvable in deterministic polynomial time:
   $$T_{\text{system}}(N) \in O(N) \subset \text{P}$$
   $\blacksquare$

---

### 5.2. Why the Problem is Neither NP-Complete nor NP-Hard

The computational complexity classes are defined over decision and optimization problems:
- **$\text{P}$**: Decision problems solvable by a deterministic Turing machine in polynomial time $O(n^k)$.
- **$\text{NP}$**: Decision problems whose positive solutions are verifiable in polynomial time.
- **$\text{NP-Complete}$**: Problems $L \in \text{NP}$ such that every problem in $\text{NP}$ can be polynomial-time reduced to $L$ ($\forall L' \in \text{NP}, L' \le_P L$).
- **$\text{NP-Hard}$**: Problems at least as hard as the hardest problems in $\text{NP}$ (do not need to be in $\text{NP}$).

| Characteristic | NP-Complete / NP-Hard Domain | DecentraWill Implementation |
| :--- | :--- | :--- |
| **Search Space** | Exponential / Combinatorial ($2^N$ or $N!$) | Fixed, Deterministic ($O(1)$ to $O(N)$) |
| **Asset Division** | Optimal Indivisible Fair Division / Multiway Number Partitioning ($NP$-Complete) | Explicit user-defined percentage allocations $\vec{w}$ with $O(N)$ linear check |
| **Governance Quorum** | Complex Coalition Formation Game Theory | Arithmetic threshold counting: $v_{\text{for}} \ge \Theta$ in $O(1)$ |
| **Access Verification** | Non-deterministic proof generation | Polynomial time digital signature check ($O(1)$) |

#### Contrast: The NP-Complete Analogue (Indivisible Fair Division)
If DecentraWill were tasked with:
> *"Given a set of $M$ indivisible real estate and luxury assets with valuations $v_1, v_2, \dots, v_M$ and $K$ heirs, partition the assets into $K$ subsets $S_1, \dots, S_K$ such that $\max_j \sum_{i \in S_j} v_i - \min_j \sum_{i \in S_j} v_i \le \epsilon$ without cash equalization."*

This would reduce to the **Multiway Number Partitioning Problem** / **Subset Sum Problem**, which is **NP-complete**. DecentraWill deliberately does **not** solve combinatorial partitioning; allocation percentages are provided explicitly by the testator.

#### Cryptographic Security vs Complexity Classes
Although DecentraWill relies on one-way hash functions (Keccak-256, SHA-256) and elliptic curve cryptography (ECDSA secp256k1) whose inversions are conjectured to be computationally intractable:
1. Cryptographic primitives are designed around **average-case hardness**, whereas NP-completeness concerns **worst-case hardness**.
2. Key cryptographic problems (e.g., discrete logarithm) belong to $\text{NP} \cap \text{co-NP}$ (and $\text{BQP}$), and are **not believed to be NP-complete**.
3. The *use* of these primitives (evaluating SHA-256 or verifying an ECDSA signature) requires only polynomial time $O(|M|)$, preserving the system's membership in **$\text{P}$**.

---

## 6. Comprehensive File Reference Matrix

| Contract / System Component | File URI | Mathematical Role |
| :--- | :--- | :--- |
| `WillRegistry` | [WillRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/WillRegistry.sol) | $\Sigma_{\text{Will}}$ lifecycle transition operator & active version function $\alpha(e)$ |
| `IntegrityAnchor` | [IntegrityAnchor.sol](file:///home/attacker/Desktop/decentraWill/contracts/IntegrityAnchor.sol) | $\Sigma_{\text{Anchor}}$ proof-of-existence mapping $\Lambda(d)$ |
| `AttestationRegistry` | [AttestationRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/AttestationRegistry.sol) | $\Sigma_{\text{Attest}}$ signature proof injector $f_{\text{attest}}(v, a, \tau)$ |
| `AssetRegistry` | [AssetRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/AssetRegistry.sol) | $\Sigma_{\text{Asset}}$ registered digital asset catalog $\Omega(h)$ |
| `GovernanceRegistry` | [GovernanceRegistry.sol](file:///home/attacker/Desktop/decentraWill/contracts/GovernanceRegistry.sol) | $\Sigma_{\text{Gov}}$ immutable proposal resolution store $\Pi(p)$ |
| `AssetTransferManager` | [AssetTransferManager.sol](file:///home/attacker/Desktop/decentraWill/contracts/AssetTransferManager.sol) | $\Sigma_{\text{Transfer}}$ replay-free execution map $E(c)$ and solvency $B \ge a$ |
| Architecture Spec | [architecture.md](file:///home/attacker/Desktop/decentraWill/docs/architecture.md) | Multi-tiered system topology and state machine definitions |
| Smart Contract Spec | [smart-contracts.md](file:///home/attacker/Desktop/decentraWill/docs/smart-contracts.md) | EVM design philosophy, storage footprint, and lifecycle diagrams |
| Security Spec | [security.md](file:///home/attacker/Desktop/decentraWill/docs/security.md) | Envelope encryption, SHA-256 audit chain, and DB concurrency constraints |
| Asset Service | [assets.service.ts](file:///home/attacker/Desktop/decentraWill/backend/src/modules/assets/assets.service.ts) | $O(N)$ linear validation of beneficiary asset percentage allocation |
| Inheritance Service | [inheritance.service.ts](file:///home/attacker/Desktop/decentraWill/backend/src/modules/inheritance/inheritance.service.ts) | Controlled release orchestration and claim lifecycle gates |

# Digital Identity Wallet with 3D Liveness and Face Match: Feature and Technical Requirements

## 1. Bidder qualifications

| ID | Requirement |
|---|---|
| QUA‑01 | The solution is designed and developed by the bidder, a company registered and operating in Bangladesh. |
| QUA‑02 | The bidder holds a current ISO/IEC 27001 (information security management) certification. |
| QUA‑03 | The bidder holds a current ISO 9001 (quality management) certification. |
| QUA‑04 | The bidder has a current SOC 2 Type II report covering its development and support operations. |

---

## 2. Functional requirements

### 2.1 Credential issuance and lifecycle

| ID | Requirement |
|---|---|
| ISS‑01 | Authorised Bank staff can define credential types (for example: Verified Customer, KYC Level, Account Holder) and their attributes from the administration console, without code changes. |
| ISS‑02 | The Bank's backend systems can issue a credential to a customer's identity wallet through an API, using data the Bank has already verified. |
| ISS‑03 | Every credential is digitally signed by the Bank, and any change to its content is detected when it is checked. |
| ISS‑04 | Each credential carries an expiry date, checked automatically at every verification. |
| ISS‑05 | The Bank can revoke an individual credential at any time (for example, account closure or failed re-KYC). A revoked credential is refused from then on. |
| ISS‑06 | Where Bank policy allows, a revoked credential can be reinstated, with the action recorded in the audit log. |
| ISS‑07 | When a customer's details change, the Bank can issue an updated credential that replaces the old one. |
| ISS‑08 | The Bank can require 3D liveness and face match (Section 2.4) to pass before a credential is issued. The credential is not issued until they have passed. |
| ISS‑09 | The status of every issuance (offered, accepted, failed, revoked) is visible in the console and reported to the Bank's backend. |

### 2.2 Identity wallet (inside the Bank's mobile app)

The identity wallet is a secure store for the customer's identity credentials, built into the Bank's mobile app. It holds no money and is not a payment or mobile financial services wallet.

| ID | Requirement |
|---|---|
| WAL‑01 | The identity wallet is delivered as an SDK embedded in the Bank's existing mobile banking app. Customers do not install a separate or third-party app. |
| WAL‑02 | SDKs are provided for both Android and iOS, with feature parity. The bidder states the minimum supported OS versions. |
| WAL‑03 | All customer-facing screens (consent and face check guidance) follow the Bank's own design, branding and wording. |
| WAL‑04 | Identity wallet keys are generated and kept in the device's secure hardware (Android Keystore / StrongBox, iOS Secure Enclave) and never leave the device. |
| WAL‑05 | The identity wallet is bound to the registered device. A credential cannot be copied or moved to another device. |
| WAL‑06 | On a new or replacement device, the customer's credentials are restored through a defined recovery process that includes the 3D face check and re-issuance by the Bank. |
| WAL‑07 | The customer does not handle credentials. When an action in the Bank's app needs proof, the customer sees what they are approving (for example, the payment details) and gives consent, with the 3D face check where required. The credential and proof exchange runs in the background. |
| WAL‑08 | The identity wallet keeps battery and data use low. |
| WAL‑09 | Customer-facing text (consent and face check guidance) is available in English and Bangla. |

### 2.3 Verification and proof

| ID | Requirement |
|---|---|
| VER‑01 | Authorised Bank staff can define proof request templates (what is asked, from which credential types, under which conditions) from the console. |
| VER‑02 | **Selective disclosure.** A proof discloses only the attributes the request asks for, never the whole credential. |
| VER‑03 | **Zero-knowledge predicate proofs.** A proof can show that a condition is met without revealing the value behind it (for example, "monthly income is at least the amount this loan needs" without revealing the income, "customer of the Bank for at least 2 years" without revealing the account-opening date, or "KYC level is at least 2"). |
| VER‑04 | A proof can be checked on the spot without contacting the issuer or looking up a central record. |
| VER‑05 | Every verification automatically checks signature, integrity, expiry and revocation status. |
| VER‑06 | Revocation is checked in a privacy-preserving way: the check does not reveal to the issuer, or to any central service, which customer is being verified, or where. |
| VER‑07 | **Passwordless sign-in.** The Bank can sign a customer in to mobile or internet banking with a proof the customer approves in the Bank's app, with the 3D face check where policy requires it. |
| VER‑08 | **Transaction approval.** The Bank can ask the customer to approve a sensitive action (payment, transfer, beneficiary change, limit change) in the Bank's app. The customer sees the details of the action before approving. |
| VER‑09 | **Identifying the customer.** The Bank's branch and call-centre systems can send a proof request to the customer's identity wallet and get a verified answer, without the customer reading out personal data or one-time codes. |
| VER‑10 | **Reuse of KYC.** Once a customer has been verified, the Bank can confirm their verified status from a proof when they open another product or service, without collecting documents again. |
| VER‑11 | The Bank can require the 3D face check for a proof. The result is not released to the Bank's systems until the check has passed. |
| VER‑12 | Proof results are delivered to the Bank's backend as signed notifications (webhooks) and are also available through the API. |
| VER‑13 | Each request has a configurable expiry, and a proof cannot be replayed for another request. |

### 2.4 3D liveness and face match

| ID | Requirement |
|---|---|
| BIO‑01 | The solution includes a **3D face liveness check** that confirms a real, living person is in front of the camera. |
| BIO‑02 | The 3D liveness check works with the standard front camera of supported Android and iOS phones. It needs no special hardware (depth sensor, infrared camera) or external device. |
| BIO‑03 | The solution includes **1:1 face matching** of the live face against the reference photo the Bank holds for the customer (for example, the KYC or national ID photo). |
| BIO‑04 | **Own technology.** The bidder has developed and owns the liveness and face-matching technology. The solution uses no third-party biometric SDK, engine, library, cloud service or licence. |
| BIO‑05 | The bidder can show its ownership and control of the biometric technology (development history, the team that maintains it, the right to modify and support it) for the whole contract period. |
| BIO‑06 | All biometric processing that decides the result runs on the Bank's own servers. No face image, video, template or score leaves the Bank's environment. |
| BIO‑07 | **Presentation attack detection.** The liveness check detects and rejects, as a minimum: printed photos, photos and videos replayed on a screen, cut-out and paper masks, and 3D masks. |
| BIO‑08 | **Injection attack detection.** The solution detects and rejects attempts to feed images or video that do not come from the device's real camera (virtual cameras, emulators, hooked or tampered apps, replayed captures). |
| BIO‑09 | **Enforced on the server.** The face check cannot be bypassed by a modified app. The server enforces the check before a credential is issued (ISS-08) or a proof result is released (VER-11). |
| BIO‑10 | Each face check is bound to one specific request or session, and its result cannot be reused or replayed for another. |
| BIO‑11 | The Bank can configure the liveness and match thresholds, and the number of attempts before the customer is referred to the Bank's fallback process. |
| BIO‑12 | The bidder states its measured accuracy figures (false accept rate, false reject rate, attack presentation error rates) and how they were measured. |
| BIO‑13 | The bidder states how long a face check takes, from opening the camera to the result, on a mid-range phone over a mobile data connection. |
| BIO‑14 | The capture screen guides the customer in plain language (position, lighting, distance) and works across skin tones, ages, and common accessories such as glasses and head coverings. |
| BIO‑15 | Face images captured for a check are encrypted in transit and at rest, kept for the period set by the Bank's retention policy, and then deleted automatically. Access to stored images is restricted by role and recorded in the audit log. |
| BIO‑16 | Every face check (time, customer, purpose, result, scores, attempt number) is recorded in the audit log, linked to its captured image while the image is kept under the Bank's retention policy. |
| BIO‑17 | The face check can also be used on its own for re-verification (for example, account recovery, dormant account reactivation, or periodic re-KYC). |
| BIO‑18 | **Certification.** An independent accredited laboratory has tested the presentation attack detection to ISO/IEC 30107-3 (for example, iBeta Level 1 and Level 2), and the bidder provides the test report. |

### 2.5 Policy and risk rules

| ID | Requirement |
|---|---|
| POL‑01 | The Bank decides, for each credential type and each proof request template, whether the 3D face check is required. |
| POL‑02 | The Bank can also require the face check by rule, using values its own systems supply with a request (for example: transaction amount at or above a threshold, a risk score, a new device, days since the last face check). |
| POL‑03 | Rules are changed from the console and take effect without a release or restart. |
| POL‑04 | Changes to policies and rules require approval by a second authorised person (maker-checker) before they take effect. |

### 2.6 Administration console

| ID | Requirement |
|---|---|
| ADM‑01 | A web console for Bank staff to manage credential types, proof request templates, policies, API keys, users and system settings. |
| ADM‑02 | The console is published on a separate address from customer-facing services and can be restricted to the Bank's internal network. |
| ADM‑03 | **Role-based access control.** Permissions are granted per action (for example: issue, revoke, view customer data, approve, manage users). The Bank can create its own roles from these actions. |
| ADM‑04 | Administrators manage users and permissions only. They cannot carry out operational actions such as issuing or revoking credentials. |
| ADM‑05 | **Maker-checker.** The following actions can be set to need approval by a second authorised person before they take effect: changes to credential types, proof request templates and their rules, face check settings, API keys, webhooks, data retention periods, user invitations, role changes, and credential reinstatement. |
| ADM‑06 | **Customer page.** Bank staff can look up a customer and see everything about them on one page: their linked devices, the credentials issued to them, their verifications and their face check history. |
| ADM‑07 | A verification view lists all verifications with their outcome, the policy applied and whether a face check was required. |
| ADM‑08 | Dashboards show issuance, verification and face check volumes and success rates over a selectable period. |
| ADM‑09 | All lists can be searched, filtered and exported to Excel and CSV. |
| ADM‑10 | A system health page shows the status of every service, the ledger and the message relay. |
| ADM‑11 | The Bank can erase one customer's personal data on request, immediately, with the erasure recorded in the audit log. |
| ADM‑12 | Support users see personal data masked by default, and must record a reason to view it unmasked. |
| ADM‑13 | **Access review report.** A report lists every console user with their roles, status (active, locked, disabled, inactive), last sign-in and active sessions, for periodic access reviews. |

### 2.7 Console sign-in and session security

| ID | Requirement |
|---|---|
| AUT‑01 | Console accounts are created by invitation only. |
| AUT‑02 | Two-factor authentication (authenticator app or emailed code) is mandatory for every console user. |
| AUT‑03 | Password policy: minimum complexity, rejection of weak and sequential passwords, no reuse of the last 3 passwords, periodic forced change, forced change at first sign-in, a strength indicator. |
| AUT‑04 | Accounts lock after a configurable number of failed attempts. A CAPTCHA or similar challenge applies on the sign-in page. |
| AUT‑05 | Sessions are held server-side. A user cannot hold more than one session at a time, and sessions close after no more than 15 minutes idle. |
| AUT‑06 | Accounts inactive for a configurable period (30/60/90 days) are disabled automatically, and the user is told by email. |
| AUT‑07 | Password reset by email, through a single-use link that expires within 10 minutes. |

### 2.8 Audit and reporting

| ID | Requirement |
|---|---|
| AUD‑01 | Every console action, configuration change, sign-in, issuance, revocation, verification and face check is written to an append-only audit log, with who did it, what, when and from where. |
| AUD‑02 | The audit log can be searched by period, user, action and customer, and exported to Excel and CSV. |
| AUD‑03 | The audit log is tamper-evident: any change or deletion of records can be detected. |
| AUD‑04 | Audit records are kept for a period the Bank sets, separately from the retention of customer personal data. |

---

## 3. Technical requirements

### 3.1 Architecture and standards

| ID | Requirement |
|---|---|
| ARC‑01 | The solution covers the full credential lifecycle: issuing, holding (identity wallet in the Bank's mobile app), verifying, 3D liveness and face match, and administration. |
| ARC‑02 | Credentials follow open, published verifiable credential standards that support selective disclosure and zero-knowledge proofs (for example, W3C Verifiable Credentials, Hyperledger AnonCreds). |
| ARC‑03 | Organisations and identity wallets are identified by decentralised identifiers (W3C DIDs). |
| ARC‑04 | All messages between the identity wallet and the Bank are end-to-end encrypted (for example, DIDComm). No intermediate service, including the message relay, can read them. |
| ARC‑05 | Public keys and credential definitions are anchored in a permissioned verifiable data registry (ledger) that the Bank runs on its own infrastructure. |
| ARC‑06 | The registry holds no personal data and no credentials, only public information needed to check signatures and revocation status. |
| ARC‑07 | There is no central store of customers' credentials. Credentials are held only in customers' identity wallets. |
| ARC‑08 | The architecture separates tiers (web, application, message relay, ledger nodes, biometric processing, database) so they can be placed in separate network zones (DMZ, application, database, ledger) behind the Bank's firewalls. |
| ARC‑09 | The solution works behind the Bank's load balancer and web application firewall. |
| ARC‑10 | Only the endpoints the identity wallet must reach are published to the internet, through the Bank's DMZ: the message relay, the identity wallet endpoints of the API (registration, face check, ledger files) and revocation data. The console, the management API, ledger nodes and databases stay on the Bank's internal network. |

### 3.2 Integration

| ID | Requirement |
|---|---|
| INT‑01 | A documented REST API (OpenAPI specification) for issuing, revoking, requesting proofs and reading results. |
| INT‑02 | Signed webhooks deliver events (issuance, proof result, face check result, revocation) to the Bank's backend, with retries. |
| INT‑03 | API access is authenticated and scoped per client system. Keys can be rotated without downtime. |
| INT‑04 | The bidder supplies a working reference integration (sample backend and sample mobile app) showing issuance, proof, transaction approval and the face check. |
| INT‑05 | The solution integrates with the Bank's core banking, mobile banking and internet banking systems through the Bank's own backend, using the API and webhooks. |
| INT‑06 | SDKs and server components are delivered as versioned releases the Bank can host in its own internal repositories. |
| INT‑07 | A test mode for the face check lets the Bank's developers run issuance, proofs and approvals end to end without real faces, for integration and UAT. |

### 3.3 Security

| ID | Requirement |
|---|---|
| SEC‑01 | All traffic from phones, users' browsers and the Bank's systems is encrypted with TLS 1.2 or higher. |
| SEC‑02 | Keys and credential stores are encrypted at rest, and the solution runs on the Bank's encrypted disk and database storage. Identity wallet data on the device is encrypted with keys held in secure hardware. |
| SEC‑03 | The Bank can rotate keys and secrets, and can rebuild the system from offline backup keys, without reissuing customers' credentials. Both procedures are documented. |
| SEC‑04 | Rate limiting and brute-force protection on all public endpoints (API, sign-in, identity wallet messaging). |
| SEC‑05 | Server components run on hardened, currently supported Linux, are compatible with the Bank's EDR/anti-malware tools, and receive security patches within an agreed time. |
| SEC‑06 | Release artefacts (container images, packages, SDKs) are signed, and their integrity is checked before installation. |
| SEC‑07 | The bidder supports the Bank's penetration testing and vulnerability assessment and fixes findings within agreed times. |

### 3.4 Privacy and data protection

| ID | Requirement |
|---|---|
| PRV‑01 | The solution collects and keeps only the data a process needs (data minimisation). |
| PRV‑02 | Personal details of finished exchanges are erased automatically after a retention period the Bank sets. |
| PRV‑03 | Biometric data is handled as set out in BIO-06 and BIO-15. |
| PRV‑04 | All data, including backups, stays in the Bank's environment, inside the country. No customer, biometric or credential data is stored in, transferred to or processed by any public cloud or bidder-operated service. |
| PRV‑05 | The bidder provides a data-flow description showing every personal data item, where it is stored, for how long and who can access it. |
| PRV‑06 | The solution supports the Bank in meeting Bangladesh Bank ICT Security Guidelines and applicable data protection law. The bidder provides a mapping of its controls to them. |

### 3.5 Deployment and infrastructure

| ID | Requirement |
|---|---|
| DEP‑01 | The whole solution is installed and run on the Bank's own infrastructure (on-premises, or in the Bank's own data centre). Server components are delivered as containers, installable on the Bank's Linux servers or virtual machines. |
| DEP‑02 | Installation, patching, upgrade and rollback are scripted and documented, and can be done by the Bank's own staff with no internet access from the servers. |
| DEP‑03 | In operation, the servers need no outbound internet access. |
| DEP‑04 | Separate environments are supported: development, UAT and production, plus DR. |
| DEP‑05 | The bidder provides a hardware and sizing specification for the Bank's expected volumes, including future growth. |

### 3.6 Availability, performance and scalability

| ID | Requirement |
|---|---|
| PER‑01 | High availability for customer-facing services, with no single point of failure in production. |
| PER‑02 | Automatic failover of the database and of the messaging services, with documented failover times. |
| PER‑03 | Scales to support the Bank's expected number of active identity wallets and verifications per hour at peak. |
| PER‑04 | The bidder provides load test results that support PER-03, and repeats them on the Bank's environment before go-live. |
| PER‑05 | The bidder states the end-to-end time of a proof request without the face check under normal load. |

### 3.7 Backup and disaster recovery

| ID | Requirement |
|---|---|
| BCP‑01 | Automated, encrypted daily backups of all data and configuration, copied to a second site. |
| BCP‑02 | The bidder states the recovery point objective (RPO) and recovery time objective (RTO) the solution achieves. |
| BCP‑03 | Documented restore and DR procedures, including recovery of keys from offline storage. Tested together with the Bank before go-live and once a year. |

### 3.8 Monitoring and operations

| ID | Requirement |
|---|---|
| OPS‑01 | Services expose health checks and metrics that the Bank's monitoring tools can collect. |
| OPS‑02 | Alerts for service failure, certificate expiry, backup failure, disk usage and abnormal error rates. |
| OPS‑03 | Structured application logs that can be forwarded to the Bank's log platform. Logs contain no biometric data or unmasked personal data. |
| OPS‑04 | Operational runbooks for routine tasks, incidents, key rotation and DR. |

---

## 4. Delivery, documentation and support

| ID | Requirement |
|---|---|
| DEL‑01 | Documentation: architecture and deployment diagrams, API reference, Android and iOS SDK guides, administrator and user manuals, runbooks, threat model. |
| DEL‑02 | Training for the Bank's IT, operations, security and audit teams, with hand-over of all material. |
| DEL‑03 | On-site support during installation, integration, UAT and go-live. |
| DEL‑04 | Support and maintenance with defined severity levels, response and resolution times, and a security patch commitment. |
| DEL‑05 | A product roadmap and support for new Android and iOS versions after their release. |

# Local AI bench report

## Machine 1: GitHub windows-latest runner (CPU only)

GitHub windows-latest runner (CPU only) · AMD EPYC 9V45 96-Core Processor                 · 4 threads · 16 GB memory · Windows Server 2025 Datacenter · Ollama 0.40.21 · prompt ssp-draft-2 · started 2026-12-11T09:14:12.300Z

### Summary

| Model | Size | Drafts | Rubric passes | Failed | Median s | Max s | All under 90 s | Median tokens/s |
|---|---|---|---|---|---|---|---|---|
| qwen3:4b-instruct | 2.5 GB | 11 | 9 of 11 | 0 | 16.1 | 26.0 | yes | 13.5 |
| gemma3:4b | 3.4 GB | 11 | 8 of 11 | 0 | 20.6 | 32.0 | yes | 14.5 |
| phi4-mini:3.8b | 2.5 GB | 11 | 9 of 11 | 0 | 14.3 | 29.3 | yes | 14.4 |
| llama3.2:3b | 2.0 GB | 11 | 1 of 11 | 0 | 14.5 | 22.4 | yes | 17.8 |
| granite4:3b | 2.1 GB | 11 | 2 of 11 | 0 | 16.4 | 46.0 | yes | 15.3 |

### Every sample

| Model | Requirement | Seconds | Tokens/s | Score | Present tense | Objectives addressed | No invented names | Under 300 words | No markup |
|---|---|---|---|---|---|---|---|---|---|
| qwen3:4b-instruct | AC.L2-3.1.1 | 21.9 | 13.5 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | AC.L2-3.1.20 | 16.5 | 13.5 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | AT.L2-3.2.1 | 15.0 | 13.3 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | AU.L2-3.3.1 | 16.1 | 13.4 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | CM.L2-3.4.6 | 14.8 | 13.8 | 4 | pass | pass | pass | pass | fail: <b, </ |
| qwen3:4b-instruct | IA.L2-3.5.3 | 20.9 | 13.6 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | IR.L2-3.6.1 | 22.8 | 13.4 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | MA.L2-3.7.5 | 10.5 | 14.2 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | MP.L2-3.8.3 | 7.8 | 14.5 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| qwen3:4b-instruct | SC.L2-3.13.11 | 15.8 | 14.0 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | SI.L2-3.14.1 | 26.0 | 12.4 | 4 | pass | pass | fail: OS | pass | pass |
| gemma3:4b | AC.L2-3.1.1 | 32.0 | 11.6 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AC.L2-3.1.20 | 22.5 | 11.4 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AT.L2-3.2.1 | 25.0 | 12.0 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AU.L2-3.3.1 | 27.6 | 13.5 | 4 | fail: will, planned | pass | pass | pass | pass |
| gemma3:4b | CM.L2-3.4.6 | 14.8 | 14.3 | 3 | pass | pass | fail: Essential | pass | fail: <b, </ |
| gemma3:4b | IA.L2-3.5.3 | 17.6 | 14.6 | 4 | fail: plan to | pass | pass | pass | pass |
| gemma3:4b | IR.L2-3.6.1 | 23.9 | 14.5 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | MA.L2-3.7.5 | 12.5 | 14.9 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | MP.L2-3.8.3 | 13.9 | 15.0 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| gemma3:4b | SC.L2-3.13.11 | 13.9 | 15.0 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | SI.L2-3.14.1 | 20.6 | 14.6 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | AC.L2-3.1.1 | 27.1 | 14.3 | 4 | pass | pass | fail: Machinists | pass | pass |
| phi4-mini:3.8b | AC.L2-3.1.20 | 14.3 | 14.4 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | AT.L2-3.2.1 | 22.3 | 14.1 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | AU.L2-3.3.1 | 29.3 | 13.3 | 4 | fail: planned | pass | pass | pass | pass |
| phi4-mini:3.8b | CM.L2-3.4.6 | 6.5 | 15.3 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | IA.L2-3.5.3 | 12.8 | 14.4 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | IR.L2-3.6.1 | 24.0 | 14.0 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | MA.L2-3.7.5 | 10.8 | 14.6 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | MP.L2-3.8.3 | 8.4 | 15.0 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| phi4-mini:3.8b | SC.L2-3.13.11 | 6.0 | 15.2 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | SI.L2-3.14.1 | 21.9 | 14.4 | 5 | pass | pass | pass | pass | pass |
| llama3.2:3b | AC.L2-3.1.1 | 22.4 | 17.5 | 3 | pass | fail: [b], [c], [d], [e], [f] | fail: Processes, Devices | pass | pass |
| llama3.2:3b | AC.L2-3.1.20 | 17.1 | 17.8 | 3 | pass | fail: [a], [b], [c], [d], [e], [f] | fail: Connections | pass | pass |
| llama3.2:3b | AT.L2-3.2.1 | 19.4 | 17.6 | 3 | pass | fail: [a], [b], [c], [d] | fail: Policies, Managers | pass | pass |
| llama3.2:3b | AU.L2-3.3.1 | 14.5 | 17.8 | 2 | fail: will, plan to | fail: [a], [b], [c], [d], [e], [f] | fail: ID | pass | pass |
| llama3.2:3b | CM.L2-3.4.6 | 10.5 | 17.8 | 4 | pass | pass | pass | pass | fail: <b, </ |
| llama3.2:3b | IA.L2-3.5.3 | 12.5 | 18.0 | 3 | pass | fail: [a], [b], [c], [d] | fail: Privileged, Multifactor | pass | pass |
| llama3.2:3b | IR.L2-3.6.1 | 19.3 | 17.6 | 3 | pass | fail: [a], [b], [c], [d], [e], [f], [g] | fail: An | pass | pass |
| llama3.2:3b | MA.L2-3.7.5 | 8.9 | 18.0 | 4 | pass | fail: [a], [b] | pass | pass | pass |
| llama3.2:3b | MP.L2-3.8.3 | 5.6 | 19.1 | 4 | pass | fail: [a], [b] | pass | pass | pass |
| llama3.2:3b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| llama3.2:3b | SC.L2-3.13.11 | 5.7 | 19.2 | 5 | pass | pass | pass | pass | pass |
| llama3.2:3b | SI.L2-3.14.1 | 18.7 | 17.5 | 4 | pass | fail: [a], [b], [c], [d], [e], [f] | pass | pass | pass |
| granite4:3b | AC.L2-3.1.1 | 20.5 | 15.3 | 3 | pass | fail: [a], [b], [c], [d], [e], [f] | fail: Machinists | pass | pass |
| granite4:3b | AC.L2-3.1.20 | 19.0 | 15.4 | 4 | pass | pass | fail: Connections | pass | pass |
| granite4:3b | AT.L2-3.2.1 | 46.0 | 14.6 | 3 | pass | fail: [a], [b], [c], [d] | pass | fail: 463 words | pass |
| granite4:3b | AU.L2-3.3.1 | 22.0 | 14.8 | 3 | fail: will | fail: [a], [b], [c], [d], [e], [f] | pass | pass | pass |
| granite4:3b | CM.L2-3.4.6 | 8.9 | 15.3 | 3 | pass | fail: [a], [b] | pass | pass | fail: <a, </, <b |
| granite4:3b | IA.L2-3.5.3 | 16.4 | 14.9 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | IR.L2-3.6.1 | 19.3 | 15.0 | 4 | pass | pass | fail: An, User | pass | pass |
| granite4:3b | MA.L2-3.7.5 | 12.8 | 15.5 | 3 | pass | fail: [a], [b] | fail: Multifactor, Nonlocal | pass | pass |
| granite4:3b | MP.L2-3.8.3 | 11.0 | 15.8 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| granite4:3b | SC.L2-3.13.11 | 10.5 | 16.0 | 4 | pass | fail: [a] | pass | pass | pass |
| granite4:3b | SI.L2-3.14.1 | 14.7 | 15.2 | 3 | pass | fail: [a], [b], [c], [d], [e], [f] | fail: Currently, There | pass | pass |

Skipped (nothing to say yet): qwen3:4b-instruct: PE.L2-3.10.1, gemma3:4b: PE.L2-3.10.1, phi4-mini:3.8b: PE.L2-3.10.1, llama3.2:3b: PE.L2-3.10.1, granite4:3b: PE.L2-3.10.1

### Drafts

#### qwen3:4b-instruct: AC.L2-3.1.1

```
[a] The Shop Owner, Quality Lead, IT Helper, and machinists are the only individuals with accounts.  
[b] Processes acting on behalf of authorized users are not currently identified or managed.  
[c] Devices authorized to connect to the system are identified, including the shop tablet, though it is not yet limited to named people.  
[d] System access is currently limited to the Shop Owner, Quality Lead, IT Helper, and machinists.  
[e] System access is not limited to processes acting on behalf of authorized users; no such processes are in place.  
[f] System access is not assessed for authorized devices (including other systems); this has not been evaluated yet.
```

#### qwen3:4b-instruct: AC.L2-3.1.20

```
[a] Connections to external systems are identified today as staff use Driftwood Mail from front office and CAD workstations.  
[b] The use of external systems is identified as Driftwood Mail is used by staff for email and communication.  
[c] Connections to external systems are verified through observed usage and system logs, though logs are not currently reviewed systematically.  
[d] The use of external systems is not verified because no audit or monitoring confirms actual usage beyond staff reports.  
[e] Connections to external systems are not controlled or limited because there is no policy or technical mechanism restricting access to external systems.  
[f] The use of external systems is not assessed because there is no formal process to evaluate or monitor how external systems are used.
```

#### qwen3:4b-instruct: AT.L2-3.2.1

```
[a] Security risks associated with organizational activities involving CUI are identified and documented in the shop’s operational procedures.  
[b] Policies, standards, and procedures related to system security are available in the shop’s internal documentation and are referenced during routine operations.  
[c] Managers, systems administrators, and users are not currently made aware of the security risks associated with their activities. There is no ongoing training or communication about these risks.  
[d] It has not been assessed whether managers, systems administrators, and users are aware of the applicable policies, standards, and procedures related to system security. No formal assessment has been conducted.
```

#### qwen3:4b-instruct: AU.L2-3.3.1

```
[a] Sign-in logs for the firewall and front office PC are currently maintained to capture user access events.  
[b] The logs include user identity, timestamp, and action type, which are sufficient to analyze and report unauthorized access.  
[c] Logs are generated automatically when users access the firewall or front office PC.  
[d] The logs on the CAD workstation are not yet active, so logs are not being created there.  
[e] There is no defined retention policy for audit logs beyond the current practice of one year for the firewall and front office PC.  
[f] Retention of logs has not been assessed for compliance with this requirement.
```

#### qwen3:4b-instruct: CM.L2-3.4.6

```
[b] The system is configured to provide only the defined essential capabilities. All non-essential features have been disabled or removed, and only core functions required for daily operations are active. This configuration is maintained by Zorbex Cloud Works, which handles system setup and ensures minimal functionality is delivered.  

[a] Essential system capabilities are defined based on the principle of least functionality. The defined capabilities include shop owner access to inventory and orders, quality lead access to inspection records, IT helper access to system logs, and machinist access to work orders and tool data. These are the only functions enabled, and all others are excluded.  

<b>Fully compliant</b>
```

#### qwen3:4b-instruct: IA.L2-3.5.3

```
[a] Privileged accounts are identified and include Shop Owner, Quality Lead, and IT Helper, who have access to systems that manage critical operations and data.  
[b] Multifactor authentication is implemented for local access to privileged accounts, requiring a one-time code after the password on both the front office PC and CAD workstation.  
[c] Multifactor authentication is not in place today for network access to privileged accounts. Network access to these accounts uses passwords only, with no second factor.  
[d] Multifactor authentication is not in place today for network access to non-privileged accounts. Machinist access uses passwords only, with no second factor.  

Driftwood Mail, the cloud service provider, handles authentication for some systems, but does not enforce multifactor authentication for network access to any accounts. The shared responsibility includes implementing multifactor authentication, but only local access for privileged accounts has been implemented. Network access for both privileged and non-privileged accounts remains password-only. No plans or dates exist for implementing multifactor authentication for network access.
```

#### qwen3:4b-instruct: IR.L2-3.6.1

```
[a] An operational incident-handling capability is established today, with defined processes for preparation, detection, analysis, containment, recovery, and user response.  
[b] The capability includes preparation, with documented procedures for risk assessments and response planning.  
[c] Detection is not in place today; there are no automated tools or monitoring systems to identify incidents.  
[d] Analysis is not in place today; there is no process or tool to investigate incidents once detected.  
[e] Containment is not in place today; no procedures exist to isolate affected systems during an incident.  
[f] Recovery is not in place today; there are no defined steps to restore systems after an incident.  
[g] User response activities are not in place today; no communication protocols or user guidance exist for incident reporting or actions.  

The Quillfeather Machining shop network has a shop owner, quality lead, IT helper, and machinist. CUI Assets, Security Protection Assets, and Out-of-Scope Assets are managed. Harborline IT Services provides managed services, and Driftwood Mail provides cloud services. Responsibility for this requirement is not recorded.
```

#### qwen3:4b-instruct: MA.L2-3.7.5

```
[a] Multifactor authentication is not applicable here because no one maintains the shop network from outside. All visits are in person and the Shop Owner stays with the visitor, so external network connections for maintenance do not occur.

[b] Nonlocal maintenance sessions are not established via external network connections, so there are no such sessions to terminate. Therefore, this objective is not in place today.
```

#### qwen3:4b-instruct: MP.L2-3.8.3

```
[a] The Quality Lead wipes old drives and shreds old paper drawings before they leave the building.  
[b] System media containing CUI is not sanitized before release for reuse. This practice is not in place today.
```

#### qwen3:4b-instruct: SC.L2-3.13.11

```
[a] FIPS-validated cryptography is not in place today to protect the confidentiality of CUI. The shop's network uses default firewall settings without review by the Shop Owner, and there is no evidence that any FIPS-validated cryptographic tools or protocols are deployed to encrypt CUI. No cryptographic measures have been implemented to ensure the confidentiality of CUI assets, and no role among the Shop Owner, Quality Lead, IT Helper, or Machinist is responsible for managing such protections. Harborline IT Services, the responsible provider, has not implemented or configured FIPS-validated cryptography for CUI protection. Driftwood Mail, the cloud service provider, is not involved in the encryption of CUI. The requirement is not met because no cryptographic protection of CUI is currently in use.
```

#### qwen3:4b-instruct: SI.L2-3.14.1

```
[a] The time to identify system flaws is specified as within 24 hours of detection.  
[b] System flaws are identified within 24 hours of detection by the IT Helper, who monitors system logs.  
[c] The time to report system flaws is specified as within 48 hours of identification.  
[d] System flaws are not reported within the specified 48-hour timeframe; reporting is ad hoc and not tracked.  
[e] The time to correct system flaws is not specified in current policies.  
[f] System flaws are not corrected within a specified time frame; no correction timeline exists.  

The shop floor tablet update is manually performed by the Machinist when they remember, with no formal process for identifying or reporting flaws. The IT Helper monitors the network but does not systematically detect or report issues. No formal process exists for correcting flaws after identification. Harborline IT Services manages OS updates but does not provide a defined process for flaw identification, reporting, or correction. CUI and security assets are managed with no defined flaw response timelines. Driftwood Mail’s cloud services are used but not subject to this requirement. Responsibility lies with ESP and Harborline IT Services, but no documented procedures exist for timely flaw handling.
```

#### gemma3:4b: AC.L2-3.1.1

```
[a] Authorized users are identified. The Shop Owner, the Quality Lead, the IT Helper, and the machinists have accounts within the Quillfeather Machining shop network. Harborline IT Services creates accounts for the Shop Owner upon request and disables them when an employee leaves.

[b] Processes acting on behalf of authorized users are identified. Currently, no processes are explicitly identified as acting on behalf of authorized users.

[c] Devices (and other systems) authorized to connect to the system are identified. The shop tablet is not yet limited to named people and is accessible to anyone.

[d] System access is limited to authorized users. Access to the system is restricted to the Shop Owner, the Quality Lead, the IT Helper, and the machinists.

[e] System access is limited to processes acting on behalf of authorized users. This is not in place today. There is no current process for managing access granted to processes.

[f] System access is limited to authorized devices (including other systems). This requirement has not been assessed yet.
```

#### gemma3:4b: AC.L2-3.1.20

```
[a] Connections to external systems are identified. Staff use Driftwood Mail from the front office PC and the CAD workstation, representing connections to external systems. Nobody connects personal laptops or phones to the shop network.

[b] The use of external systems is identified. The shop utilizes Driftwood Mail as a cloud service provider and relies on the CAD workstation for external system usage.

[c] Connections to external systems are verified. Connections to Driftwood Mail from the front office PC and the CAD workstation are verified as part of standard operational procedures.

[d] The use of external systems is verified. The verification of the use of external systems is not in place today.

[e] Connections to external systems are controlled/limited. This requirement does not apply to the Quillfeather Machining shop network as connections are currently unmanaged.

[f] The use of external systems is controlled/limited. The use of external systems has not been assessed yet.
```

#### gemma3:4b: AT.L2-3.2.1

```
[a] Security risks associated with organizational activities involving CUI are identified. The IT Helper regularly identifies potential security risks related to CUI handling during machining operations, primarily focusing on data access and potential vulnerabilities within the shop network.

[b] Policies, standards, and procedures related to the security of the system are identified. The Harborline IT Services managed service agreement outlines security standards and procedures for the Quillfeather Machining shop network, including data protection protocols and incident response plans.

[c] Managers, systems administrators, and users of the system are made aware of the security risks associated with their activities. Awareness of security risks is not currently in place. There is no formal communication or training program to inform the Shop Owner, Quality Lead, or IT Helper about potential risks related to CUI handling.

[d] Managers, systems administrators, and users of the system are made aware of the applicable policies, standards, and procedures related to the security of the system. This objective has not been assessed. There is no documented process to ensure that the Shop Owner, Quality Lead, or IT Helper are informed about the security standards and procedures defined by Harborline IT Services.
```

#### gemma3:4b: AU.L2-3.3.1

```
[a] Audit logs needed (i.e., event types to be logged) to enable the monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity are specified. The shop currently maintains sign-in logs from the firewall and the front office PC. Plans are in place to enable logging on the CAD workstation, and this will be implemented next quarter.

[b] The content of audit records needed to support monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity is defined. Sign-in logs capture user access to the firewall and front office PC. The content of logs for the CAD workstation will be defined before it is enabled.

[c] Audit records are created (generated). Sign-in logs are generated automatically by the firewall and the front office PC. Log generation for the CAD workstation is planned for next quarter.

[d] Audit records, once created, contain the defined content. The sign-in logs from the firewall and front office PC contain the necessary user access information. The content of logs for the CAD workstation has not yet been defined.

[e] Audit records are retained as defined. The shop currently plans to retain the sign-in logs from the firewall and front office PC for one year. Retention requirements for the CAD workstation logs have not yet been defined.

[f] Audit records are retained as defined. The retention of audit records has not yet been assessed.
```

#### gemma3:4b: CM.L2-3.4.6

```
<b>Fully compliant</b>

[a] Not Met: Essential system capabilities are defined based on the principle of least functionality. Harborline IT Services manages the Quillfeather Machining shop network, but the application of the principle of least functionality has not yet been formally assessed or implemented. The system configuration currently includes all available capabilities, and there is no documented process for ensuring that only essential functionalities are provided.

[b] Not Assessed: The system is configured to provide only the defined essential capabilities. The configuration of the Quillfeather Machining shop network is managed by Harborline IT Services. It has not been assessed to determine if it aligns with the principle of least functionality, and therefore, the assessment status is currently unknown.
```

#### gemma3:4b: IA.L2-3.5.3

```
[a] Privileged accounts are identified. The Shop Owner, Quality Lead, and IT Helper all have accounts considered privileged within the Quillfeather Machining shop network. These accounts are recognized and tracked by Driftwood Mail.

[b] Multifactor authentication is implemented for local access to privileged accounts. The front office PC and the CAD workstation both require a one-time code after entering the password for access to their respective privileged accounts.

[c] Multifactor authentication is not in place for network access to privileged accounts. Network access to privileged accounts relies solely on password authentication. There is no current plan to implement multifactor authentication for this network access.

[d] Multifactor authentication is not in place for network access to non-privileged accounts. Network access to accounts for the Shop Owner, Quality Lead, and IT Helper relies solely on password authentication. There is no current plan to implement multifactor authentication for this network access.
```

#### gemma3:4b: IR.L2-3.6.1

```
[a] An operational incident-handling capability is established for the Quillfeather Machining shop network. The IT Helper, part-time, currently responds to minor network issues and security alerts, escalating to Harborline IT Services when necessary.

[b] The operational incident-handling capability does not include preparation. There is no documented process or checklist for proactively identifying potential vulnerabilities or rehearsing incident response scenarios.

[c] The operational incident-handling capability includes detection. Harborline IT Services monitors the network for security breaches and performance issues, and alerts the Shop Owner and Quality Lead to any identified anomalies.

[d] The operational incident-handling capability does not include analysis. There is no designated individual or process for thoroughly investigating the root cause of reported incidents before implementing a solution.

[e] The operational incident-handling capability does not include containment. Containment of incidents is primarily managed by Harborline IT Services, involving isolating affected systems and restricting network access.

[f] The operational incident-handling capability does not include recovery. Recovery efforts are typically handled by Harborline IT Services, often requiring restoration of data from backups.

[g] The operational incident-handling capability includes user response activities. The Shop Owner and Quality Lead are informed of incidents and instructed on any necessary actions, such as temporarily halting production or reporting issues to relevant stakeholders.
```

#### gemma3:4b: MA.L2-3.7.5

```
[a] Multifactor authentication is not used to establish nonlocal maintenance sessions via external network connections. Nobody maintains the shop network from outside. The machine tool maker visits in person and the Shop Owner stays with the visitor. This requirement does not apply to the Quillfeather Machining shop network as maintenance is performed on-site by authorized personnel.

[b] Nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete. The Shop Owner terminates any external network connections when the machine tool maker’s visit is complete. This is achieved through manual disconnection of the network cable by the Shop Owner.
```

#### gemma3:4b: MP.L2-3.8.3

```
[a] The Quality Lead wipes old drives and shreds old paper drawings before they leave the building. This ensures that all system media containing CUI is sanitized or destroyed before disposal. The Quality Lead performs this action as part of their standard operating procedures.

[b] System media containing CUI is not sanitized before it is released for reuse. There is currently no process in place to sanitize system media before it is released for reuse. This requirement has not been assessed.

The Quillfeather Machining shop network includes CUI Assets, Security Protection Assets, and Out-of-Scope Assets. Harborline IT Services provides managed services, and Driftwood Mail offers a cloud service provider solution. The Organization is responsible for this requirement.
```

#### gemma3:4b: SC.L2-3.13.11

```
[a] Not Met: FIPS-validated cryptography is not employed to protect the confidentiality of CUI. The Shop Owner does not review the firewall’s default settings, and there is no current implementation of FIPS-validated cryptography to protect CUI. ESP, with the assistance of Harborline IT Services, is responsible for ensuring compliance with this requirement. Currently, CUI is not protected by FIPS-validated cryptography. There is no plan or schedule for implementing this protection. The IT Helper and Quality Lead do not directly contribute to this requirement. The Quillfeather Machining shop network utilizes CUI assets, and relies on Harborline IT Services for managed services, including security oversight. Driftwood Mail provides a cloud service provider function.
```

#### gemma3:4b: SI.L2-3.14.1

```
[a] The ESP monitors the office computers and the shop floor tablet. When a system flaw is identified, such as a software malfunction or security vulnerability, the ESP immediately reports it to Harborline IT Services. The time within which to identify system flaws is defined by monthly operating system update schedules.

[b] The Machinist identifies system flaws on the shop floor tablet by manually updating the system when necessary. The ESP observes the Machinist’s actions and confirms the identification of any system flaws.

[c] Harborline IT Services receives reports of system flaws from the ESP. They then report the system flaws to the Shop Owner within a specified timeframe, typically within 24 hours of receipt.

[d] System flaws are not consistently reported within the specified timeframe. There is no established process for the ESP to proactively communicate identified flaws to Harborline IT Services.

[e] The time within which to correct system flaws has not been assessed. This aspect of the requirement is currently under development.

[f] The time within which to correct system flaws has not been assessed. This aspect of the requirement is currently under development.
```

#### phi4-mini:3.8b: AC.L2-3.1.1

```
[a] Authorized users are identified as the Shop Owner, Quality Lead, IT Helper, and Machinists. These individuals have accounts created by Harborline IT Services upon request and are deactivated when someone leaves the shop.

[b] Processes acting on behalf of authorized users are identified as the Shop Owner, Quality Lead, IT Helper, and Machinists. These processes are linked to the respective accounts of the authorized users.

[c] Devices (and other systems) authorized to connect to the system are identified as the shop tablet and other systems managed by Harborline IT Services. However, the shop tablet is not yet limited to named people.

[d] System access is limited to authorized users. This is done by creating accounts for the Shop Owner, Quality Lead, IT Helper, and Machinists, which are managed by Harborline IT Services.

[e] System access is not limited to processes acting on behalf of authorized users. Currently, there is no limitation on system access for processes acting on behalf of authorized users.

[f] System access is not assessed to be limited to authorized devices (including other systems). This has not been assessed yet.
```

#### phi4-mini:3.8b: AC.L2-3.1.20

```
[a] Connections to external systems are identified. Staff use Driftwood Mail from the front office PC and the CAD workstation.

[b] The use of external systems is identified. Staff use Driftwood Mail from the front office PC and the CAD workstation.

[c] Connections to external systems are verified. Staff use Driftwood Mail from the front office PC and the CAD workstation.

[d] The use of external systems is verified. Staff use Driftwood Mail from the front office PC and the CAD workstation.

[e] Connections to external systems are controlled/limited. Nobody connects personal laptops or phones to the shop network.

[f] The use of external systems is controlled/limited. Nobody connects personal laptops or phones to the shop network.
```

#### phi4-mini:3.8b: AT.L2-3.2.1

```
[a] Security risks associated with organizational activities involving CUI are identified. Today, the Quality Lead and IT Helper are aware of the security risks associated with their activities involving CUI. They have been trained on the security risks and have access to the security policies, standards, and procedures related to the security of the system.

[b] Policies, standards, and procedures related to the security of the system are identified. Today, the policies, standards, and procedures related to the security of the system are identified and available to the shop's managers, systems administrators, and users of the system.

[c] Managers, systems administrators, and users of the system are made aware of the security risks associated with their activities. Today, managers, systems administrators, and users of the system are not made aware of the security risks associated with their activities. There is no plan in place to make them aware of the security risks.

[d] Managers, systems administrators, and users of the system are made aware of the applicable policies, standards, and procedures related to the security of the system. Today, it has not been assessed whether managers, systems administrators, and users of the system are made aware of the applicable policies, standards, and procedures related to the security of the system.
```

#### phi4-mini:3.8b: AU.L2-3.3.1

```
[a] Met: audit logs needed (i.e., event types to be logged) to enable the monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity are specified. The firewall and the front office PC keep sign-in logs, and there are plans to turn on logging for the CAD workstation next quarter.

[b] Met: the content of audit records needed to support monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity is defined. The content of the sign-in logs kept by the firewall and the front office PC is sufficient for monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity.

[c] Met: audit records are created (generated). The firewall and the front office PC generate sign-in logs, and there are plans to start generating logs for the CAD workstation next quarter.

[d] Not Met: audit records, once created, contain the defined content. The content of the sign-in logs kept by the firewall and the front office PC is not sufficient for monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity.

[e] Not Met: retention requirements for audit records are defined. There are no defined retention requirements for the sign-in logs kept by the firewall and the front office PC, and there are no defined retention requirements for the logs planned to be generated for the CAD workstation next quarter.

[f] Not Assessed: audit records are retained as defined. The retention requirements for the sign-in logs kept by the firewall and the front office PC, and the logs planned to be generated for the CAD workstation next quarter, have not been assessed yet.
```

#### phi4-mini:3.8b: CM.L2-3.4.6

```
[b] Not Assessed: the system is configured to provide only the defined essential capabilities.

[a] Not Met: essential system capabilities are defined based on the principle of least functionality.
```

#### phi4-mini:3.8b: IA.L2-3.5.3

```
[a] Privileged accounts are identified as the Shop Owner, Quality Lead, and IT Helper (part-time).

[b] Multifactor authentication is implemented for local access to privileged accounts. Driftwood Mail asks for a one-time code after the password for the Shop Owner and Quality Lead.

[c] Multifactor authentication is not implemented for network access to privileged accounts. The front office PC and the CAD workstation ask for a password only.

[d] Multifactor authentication is not implemented for network access to non-privileged accounts. There is no mention of multifactor authentication for non-privileged accounts in the current statement.
```

#### phi4-mini:3.8b: IR.L2-3.6.1

```
[a] An operational incident-handling capability is not established in the Quillfeather Machining shop network. There is no formal process or team dedicated to managing incidents, and no clear roles or responsibilities have been assigned for incident handling.

[b] The operational incident-handling capability does not include preparation. There is no documented incident response plan or procedures in place to guide the preparation for incident handling.

[c] The operational incident-handling capability has not been assessed for detection. There is no system or process in place to detect incidents, and it is unclear whether incidents are being identified and reported.

[d] The operational incident-handling capability has not been assessed for analysis. There is no process or team in place to analyze and understand the root cause of incidents, which is crucial for preventing future incidents.

[e] The operational incident-handling capability has not been assessed for containment. There is no process or team in place to contain incidents and minimize their impact on the organization.

[f] The operational incident-handling capability has not been assessed for recovery. There is no process or team in place to recover from incidents and restore normal operations.

[g] The operational incident-handling capability has not been assessed for user response activities. There is no process or team in place to manage user response activities, such as communicating with users about the incident and providing support during the recovery process.
```

#### phi4-mini:3.8b: MA.L2-3.7.5

```
[a] Not Applicable: multifactor authentication is not required for establishing nonlocal maintenance sessions via external network connections because nobody maintains the shop network from outside. The shop network is maintained in person by the machine tool maker, and the Shop Owner stays with the visitor during their visits.

[b] Met: nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete. The shop network is maintained in person, so there are no nonlocal maintenance sessions to terminate.
```

#### phi4-mini:3.8b: MP.L2-3.8.3

```
[a] Met: System media containing CUI is sanitized before disposal. The Quality Lead wipes old drives and shreds old paper drawings before they leave the building.

[b] Met: System media containing CUI is sanitized before it is released for reuse. The Quality Lead wipes old drives and shreds old paper drawings before they leave the building.
```

#### phi4-mini:3.8b: SC.L2-3.13.11

```
[a] FIPS-validated cryptography is not employed to protect the confidentiality of CUI. The firewall uses its default settings and the Shop Owner has not reviewed them.
```

#### phi4-mini:3.8b: SI.L2-3.14.1

```
[a] The time within which to identify system flaws is specified. System flaws are identified within the specified time frame. Harborline IT Services installs operating system updates on the office computers each month. The shop floor tablet is updated by hand when the Machinist remembers.

[b] System flaws are identified within the specified time frame. Harborline IT Services installs operating system updates on the office computers each month. The shop floor tablet is updated by hand when the Machinist remembers.

[c] The time within which to report system flaws is specified. System flaws are reported within the specified time frame. Harborline IT Services installs operating system updates on the office computers each month. The shop floor tablet is updated by hand when the Machinist remembers.

[d] System flaws are not reported within the specified time frame. Harborline IT Services installs operating system updates on the office computers each month. The shop floor tablet is updated by hand when the Machinist remembers.

[e] The time within which to correct system flaws is not specified. System flaws are not assessed yet.

[f] System flaws are not assessed yet. Harborline IT Services installs operating system updates on the office computers each month. The shop floor tablet is updated by hand when the Machinist remembers.
```

#### llama3.2:3b: AC.L2-3.1.1

```
[a] Authorized users are identified by having accounts created and managed by Harborline IT Services, which only activates accounts for the Shop Owner, Quality Lead, IT Helper, and machinists upon request and deactivates them when someone leaves.

[ b ] Processes acting on behalf of authorized users are not identified today, as there is no process management or monitoring in place to track and limit access to these processes.

[ c ] Devices (and other systems) authorized to connect to the system are not identified today, as the shop tablet is not yet limited to named people and other devices are not restricted.

[ d ] System access is limited to authorized users, as only the Shop Owner, Quality Lead, IT Helper, and machinists have accounts and access to the system.

[ e ] System access is not limited to processes acting on behalf of authorized users, as there is no process management or monitoring in place to track and limit access to these processes.

[ f ] System access is limited to authorized devices (including other systems) is not applicable here, as the shop does not have other systems to connect to.
```

#### llama3.2:3b: AC.L2-3.1.20

```
[ a ] Connections to external systems are identified. Today, the shop identifies connections to external systems, such as Driftwood Mail, through regular reviews of network activity and system logs.

[ b ] The use of external systems is identified. The shop identifies the use of external systems, such as Driftwood Mail, through regular reviews of network activity and system logs.

[ c ] Connections to external systems are verified. Today, the shop verifies connections to external systems, such as Driftwood Mail, through regular reviews of network activity and system logs.

[ d ] The use of external systems is verified. The use of external systems, such as Driftwood Mail, is not verified today, as the shop does not have a formal process in place for verifying this information.

[ e ] Connections to external systems are controlled/limited. This requirement does not apply to the shop as it does not have a network that allows personal laptops or phones to be connected.

[ f ] The use of external systems is controlled/limited. This requirement has not been assessed yet, as the shop's current processes for controlling and limiting external system use have not been evaluated.
```

#### llama3.2:3b: AT.L2-3.2.1

```
[ a ] Security risks associated with organizational activities involving CUI are identified.

The security risks associated with organizational activities involving CUI are identified through regular risk assessments and vulnerability scans. The IT Helper performs these assessments and reports back to the Quality Lead and Shop Owner, who review and implement necessary measures to mitigate identified risks.

[ b ] Policies, standards, and procedures related to the security of the system are identified.

The organization has established policies, standards, and procedures for securing CUI Assets, Security Protection Assets, and other sensitive information. These policies are reviewed and updated annually, and are communicated to all relevant personnel, including the IT Helper, Quality Lead, and Shop Owner.

[ c ] Managers, systems administrators, and users of the system are made aware of the security risks associated with their activities.

Unfortunately, managers, systems administrators, and users of the system are not made aware of the security risks associated with their activities. There is no plan or date for implementation, and it is not currently in place.

[ d ] Managers, systems administrators, and users of the system are made aware of the applicable policies, standards, and procedures related to the security of the system.

The organization has not assessed the awareness of applicable policies, standards, and procedures related to the security of the system among managers, systems administrators, and users.
```

#### llama3.2:3b: AU.L2-3.3.1

```
[A] We log sign-in events for the firewall and the front office PC, and we plan to log sign-in events for the CAD workstation next quarter.

[B] The log entries contain the event type, user ID, and timestamp, which will enable us to monitor, analyze, investigate, and report on unlawful or unauthorized system activity.

[C] We create audit logs for the firewall and the front office PC, and we plan to create audit logs for the CAD workstation next quarter.

[D] The audit logs created today do not contain the defined content, and we do not have a plan to add it in the future.

[E] We do not have retention requirements defined for audit records, and we do not have a plan to establish them.

[F] This requirement does not apply to audit records that are retained by Harborline IT Services, as it is their responsibility to retain the records.
```

#### llama3.2:3b: CM.L2-3.4.6

```
<b>Fully compliant</b>

[ [a] ] The system is configured to provide only essential capabilities. Our system is designed to meet the minimum requirements for the shop's operations, ensuring that only necessary features are enabled. This approach helps to minimize unnecessary complexity and reduce the attack surface.

[ [b] ] The system is configured to provide only the defined essential capabilities. Our system is configured to meet the specific needs of the shop, with only the necessary features and functionalities enabled. This ensures that the system is optimized for performance and security, and that only the required capabilities are available to users.
```

#### llama3.2:3b: IA.L2-3.5.3

```
[Met] Privileged accounts are identified through the use of unique identifiers and access controls, ensuring that only authorized personnel can access these accounts.

[Met] Multifactor authentication is implemented for local access to privileged accounts, requiring users to provide a password and a one-time code sent via Driftwood Mail.

[Not Met] Multifactor authentication is not implemented for network access to privileged accounts, allowing anyone with network access to potentially access these accounts without additional verification.

[Not Met] Multifactor authentication is not implemented for network access to non-privileged accounts, leaving these accounts vulnerable to unauthorized access over the network.

The requirement does not apply to non-privileged accounts that are not accessed over the network, as this is not a relevant consideration for network access.
```

#### llama3.2:3b: IR.L2-3.6.1

```
[ a ] An operational incident-handling capability is established through a documented process that includes preparation, detection, analysis, containment, recovery, and user response activities. The shop owner, quality lead, and IT helper are responsible for ensuring the process is followed in the event of an incident. The process is reviewed and updated annually to ensure it remains effective.

[ b ] The operational incident-handling capability does not include preparation in place today. There is no plan or date for implementation, and it is not currently in place.

[ c ] The operational incident-handling capability does not apply here, as it is not relevant to the shop's current operations.

[ d ] The operational incident-handling capability does not include analysis in place today. There is no plan or date for implementation, and it is not currently in place.

[ e ] The operational incident-handling capability does not include containment in place today. There is no plan or date for implementation, and it is not currently in place.

[ f ] The operational incident-handling capability does not include recovery in place today. There is no plan or date for implementation, and it is not currently in place.

[ g ] The operational incident-handling capability does not include user response activities in place today. There is no plan or date for implementation, and it is not currently in place.
```

#### llama3.2:3b: MA.L2-3.7.5

```
[ ] Nobody uses multifactor authentication to establish nonlocal maintenance sessions via external network connections. This is because the IT Helper is the only person who occasionally accesses the shop network remotely, and they do not use multifactor authentication.

[ ] The nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete. The IT Helper uses their local login credentials to access the network, and when they are done, they simply log out.
```

#### llama3.2:3b: MP.L2-3.8.3

```
[ a ] The Quality Lead shreds old drives containing CUI before they leave the building.

[ b ] The IT Helper does not sanitize drives containing CUI before they are released for reuse.
```

#### llama3.2:3b: SC.L2-3.13.11

```
[a] FIPS-validated cryptography is not currently employed to protect the confidentiality of CUI. The firewall uses its default settings, which do not include FIPS-validated cryptography, and the Shop Owner has not reviewed them.
```

#### llama3.2:3b: SI.L2-3.14.1

```
[ a ] The time within which to identify system flaws is specified as monthly, with the IT Helper reviewing the shop's network for any issues or anomalies on the first day of each month.

[ b ] System flaws are identified within the specified time frame, as the IT Helper reviews the network on the first day of each month and reports any issues found.

[ c ] The time within which to report system flaws is specified as within 24 hours of identifying the issue, with the IT Helper reporting any issues found during the monthly review to the Quality Lead and Shop Owner.

[ d ] System flaws are not reported within the specified time frame, as there is no established process for reporting issues outside of the monthly review, and the IT Helper relies on the Machinist to manually update the shop floor tablet.

[ e ] The time within which to correct system flaws is not specified, as the IT Helper is not responsible for making changes to the network, and the Shop Owner and Quality Lead are not involved in the correction process.

[ f ] System flaws are not corrected within the specified time frame, as there is no established process for correcting issues outside of the monthly review, and the IT Helper relies on the Machinist to manually update the shop floor tablet.
```

#### granite4:3b: AC.L2-3.1.1

```
[Requirement AC.L2-3.1.1 is implemented by limiting system access to authorized users, processes acting on behalf of authorized users, and devices (including other systems). The shop's system access is limited to authorized users, such as the Shop Owner, Quality Lead, IT Helper, and Machinists, who have accounts created by Harborline IT Services and deactivated when they leave. Processes acting on behalf of authorized users are also identified and limited. Devices and other systems authorized to connect to the system are not yet limited to named people. System access is limited to authorized users, but it is not limited to processes acting on behalf of authorized users. System access is not limited to authorized devices (including other systems) and has not been assessed yet.]
```

#### granite4:3b: AC.L2-3.1.20

```
[a] Met: Connections to external systems are identified. The shop uses Driftwood Mail from the front office PC and the CAD workstation. There is no list of outside systems maintained by the shop.

[b] Met: The use of external systems is identified. The shop owner and quality lead are aware of the use of Driftwood Mail for communication.

[c] Met: Connections to external systems are verified. The shop owner and IT helper have confirmed that the front office PC and CAD workstation are the only systems connected to the shop network.

[d] Not Met: The use of external systems is verified. There is no verification process in place for the use of Driftwood Mail or any other external systems.

[e] Not Applicable: Connections to external systems are controlled/limited. The shop does not have a list of outside systems, and therefore, there is no need to control or limit connections.

[f] Not Assessed: The use of external systems is controlled/limited. It has not been assessed whether the use of Driftwood Mail or any other external systems is controlled or limited.
```

#### granite4:3b: AT.L2-3.2.1

```
[Requirement AT.L2-3.2.1] is implemented by ensuring that the Shop Owner, Quality Lead, IT Helper, and Machinist are made aware of the security risks associated with their activities involving CUI Assets. This is done through regular security awareness training sessions provided by the IT Helper and Quality Lead. The security risks are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network, which includes the IT Helper and the Shop Owner. The policies, standards, and procedures related to the security of the system are identified and communicated to the IT Helper and the Shop Owner. These policies, standards, and procedures are provided by the Managed service provider, Harborline IT Services. The security risks associated with the activities involving CUI Assets are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The policies, standards, and procedures related to the security of the system are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The security risks associated with the activities involving CUI Assets are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The policies, standards, and procedures related to the security of the system are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The security risks associated with the activities involving CUI Assets are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The policies, standards, and procedures related to the security of the system are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The security risks associated with the activities involving CUI Assets are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The policies, standards, and procedures related to the security of the system are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The security risks associated with the activities involving CUI Assets are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The policies, standards, and procedures related to the security of the system are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The security risks associated with the activities involving CUI Assets are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The policies, standards, and procedures related to the security of the system are identified and communicated to the managers, systems administrators, and users of the Quillfeather Machining shop network. The security risks associated with the activities involving CUI Assets are identified
```

#### granite4:3b: AU.L2-3.3.1

```
[Requirement AU.L2-3.3.1 is implemented by creating and retaining system audit logs and records needed for monitoring, analyzing, investigating, and reporting unlawful or unauthorized system activity. The shop owner and IT Helper are responsible for this requirement, with Harborline IT Services providing managed services.]

[Audit logs needed for monitoring, analyzing, investigating, and reporting unlawful or unauthorized system activity are specified. The shop owner and IT Helper specify that the firewall and front office PC keep sign-in logs. The CAD workstation will have logging turned on next quarter, with logs kept for one year.]

[Audit records needed to support monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity are defined. The shop owner and IT Helper define the content of audit records needed to support monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity.]

[Audit records are created (generated). The firewall and front office PC keep sign-in logs. The CAD workstation will have logging turned on next quarter.]

[Audit records, once created, contain the defined content. This is not in place today, with no plan or date.]

[Audit records are retained as defined. This is not in place today, with no plan or date.]
```

#### granite4:3b: CM.L2-3.4.6

```
<a> Fully met today by defining essential system capabilities based on the principle of least functionality, with Harborline IT Services ensuring these capabilities are implemented in the Quillfeather Machining shop network.</a>
<b> Not Assessed today, as the assessment of whether the system provides only the defined essential capabilities has not been conducted yet.</b>
```

#### granite4:3b: IA.L2-3.5.3

```
Requirement IA.L2-3.5.3 is about using multifactor authentication for local and network access to privileged accounts and for network access to non-privileged accounts. 

[a] Met: privileged accounts are identified. This is done today by the Shop Owner, who ensures that all privileged accounts are properly identified and documented.

[b] Met: multifactor authentication is implemented for local access to privileged accounts. The front office PC and the CAD workstation require a password only, which is a form of local multifactor authentication.

[c] Not Met: multifactor authentication is implemented for network access to privileged accounts. This is not in place today, and there is no plan or date for implementation.

[d] Not Met: multifactor authentication is implemented for network access to non-privileged accounts. This is also not in place today, and there is no plan or date for implementation.
```

#### granite4:3b: IR.L2-3.6.1

```
[a] Met: An operational incident-handling capability is established for the Quillfeather Machining shop network, encompassing all aspects from preparation to user response activities, ensuring comprehensive protection of CUI Assets and Security Protection Assets.

[b] Not Met: The preparation phase for incident handling is not currently in place, lacking a structured plan or designated personnel to prepare for potential incidents affecting the network.

[c] Not Assessed: The detection aspect of the incident-handling capability has not been assessed yet, and thus, its current state remains unknown.

[d] Not Assessed: The analysis of incidents has not been assessed yet, and therefore, its current state is not known.

[e] Not Assessed: The containment of incidents has not been assessed yet, and thus, its current state remains unknown.

[f] Not Assessed: The recovery process following an incident has not been assessed yet, and therefore, its current state is not known.

[g] Not Assessed: User response activities during an incident have not been assessed yet, and thus, their current state remains unknown.
```

#### granite4:3b: MA.L2-3.7.5

```
[Not Applicable]: Multifactor authentication is not used to establish nonlocal maintenance sessions via external network connections in the Quillfeather Machining shop network. The machine tool maker visits in person and the Shop Owner stays with the visitor, ensuring the maintenance is conducted locally without the need for external network connections.

[Met]: Nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete in the Quillfeather Machining shop network. This is done today by ensuring that all nonlocal maintenance sessions are properly logged and closed once the maintenance tasks are completed, thus terminating the connections and maintaining the security of the network.
```

#### granite4:3b: MP.L2-3.8.3

```
[Requirement MP.L2-3.8.3] is met today as the Quality Lead wipes old drives and shreds old paper drawings before they leave the building. This ensures that system media containing CUI is sanitized before disposal or release for reuse, aligning with the requirement's objective [a].

[Requirement MP.L2-3.8.3] is not met today as there is no process in place to sanitize system media containing CUI before it is released for reuse, which is required by the requirement's objective [b].
```

#### granite4:3b: SC.L2-3.13.11

```
[F] The objective of employing FIPS-validated cryptography to protect the confidentiality of CUI is not met today. The firewall is using its default settings, and the Shop Owner has not reviewed these settings. The responsibility for this requirement is with the ESP, specifically the Harborline IT Services, which manages the Quillfeather Machining shop network. The current implementation does not involve the use of FIPS-validated cryptography for the protection of CUI, as the firewall is not configured to utilize such cryptographic measures.
```

#### granite4:3b: SI.L2-3.14.1

```
[Met]: The Quality Lead is responsible for identifying system flaws in the Quillfeather Machining shop network. They regularly review system performance and report any issues they find.

[Met]: The IT Helper, working alongside the Quality Lead, ensures that system flaws are identified and documented promptly.

[Met]: The Quality Lead communicates any identified system flaws to the Shop Owner and the IT Helper within the specified time frame.

[Not Met]: Currently, there is no system in place to ensure that system flaws are reported within the specified time frame.

[Not Assessed]: The time frame for correcting system flaws has not been specified or assessed.

[Not Assessed]: There is no assessment of whether system flaws are corrected within the specified time frame.
```

## Limits

- The rubric is mechanical: it checks tense, that every objective letter is present, invented names, length and markup. It does not judge whether a draft is true or useful; that is the ratings sheet.
- A name that appears in the shop's own text (its statement, roles, providers) passes the invented-names check, so a model that repeats a name from the shop's own statement is not caught.
- Seconds are wall clock around one request. Medians, maximums and the 90 s bar count drafts only; a skipped sample is not a draft, and a failed one counts against the bar.

# Local AI bench report

## Machine 1: GitHub windows-latest runner (CPU only)

GitHub windows-latest runner (CPU only) · AMD EPYC 9V74 80-Core Processor                 · 4 threads · 16 GB memory · Windows Server 2025 Datacenter · Ollama 0.40.21 · prompt ssp-draft-1 · started 2026-12-11T07:31:10.699Z

### Summary

| Model | Size | Drafts | Rubric passes | Failed | Median s | Max s | All under 90 s | Median tokens/s |
|---|---|---|---|---|---|---|---|---|
| qwen3:4b-instruct | 2.5 GB | 11 | 10 of 11 | 0 | 29.8 | 31.5 | yes | 11.5 |
| gemma3:4b | 3.4 GB | 11 | 5 of 11 | 0 | 27.8 | 41.1 | yes | 11.6 |
| phi4-mini:3.8b | 2.5 GB | 11 | 8 of 11 | 0 | 21.7 | 34.0 | yes | 12.3 |
| llama3.2:3b | 2.0 GB | 11 | 4 of 11 | 0 | 20.4 | 31.0 | yes | 15.0 |
| granite4:3b | 2.1 GB | 11 | 6 of 11 | 0 | 18.6 | 27.1 | yes | 13.8 |

### Every sample

| Model | Requirement | Seconds | Tokens/s | Score | Present tense | Objectives addressed | No invented names | Under 300 words | No markup |
|---|---|---|---|---|---|---|---|---|---|
| qwen3:4b-instruct | AC.L2-3.1.1 | 29.8 | 11.6 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | AC.L2-3.1.20 | 22.6 | 11.7 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | AT.L2-3.2.1 | 30.0 | 11.4 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | AU.L2-3.3.1 | 22.8 | 11.4 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | CM.L2-3.4.6 | 30.9 | 11.5 | 4 | pass | pass | pass | pass | fail: <b, </ |
| qwen3:4b-instruct | IA.L2-3.5.3 | 31.4 | 11.5 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | IR.L2-3.6.1 | 30.5 | 11.4 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | MA.L2-3.7.5 | 24.9 | 11.7 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | MP.L2-3.8.3 | 21.9 | 11.8 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| qwen3:4b-instruct | SC.L2-3.13.11 | 27.2 | 11.7 | 5 | pass | pass | pass | pass | pass |
| qwen3:4b-instruct | SI.L2-3.14.1 | 31.5 | 11.3 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AC.L2-3.1.1 | 41.1 | 11.5 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AC.L2-3.1.20 | 27.9 | 12.2 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AT.L2-3.2.1 | 27.2 | 12.2 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | AU.L2-3.3.1 | 29.5 | 10.8 | 4 | fail: will | pass | pass | pass | pass |
| gemma3:4b | CM.L2-3.4.6 | 30.6 | 9.5 | 3 | pass | pass | fail: The | pass | fail: ** |
| gemma3:4b | IA.L2-3.5.3 | 27.8 | 9.5 | 4 | fail: plan to | pass | pass | pass | pass |
| gemma3:4b | IR.L2-3.6.1 | 36.0 | 9.7 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | MA.L2-3.7.5 | 21.9 | 11.6 | 5 | pass | pass | pass | pass | pass |
| gemma3:4b | MP.L2-3.8.3 | 21.9 | 12.3 | 4 | pass | pass | fail: Controlled, Unclassified, Information | pass | pass |
| gemma3:4b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| gemma3:4b | SC.L2-3.13.11 | 25.4 | 12.4 | 4 | fail: plan to | pass | pass | pass | pass |
| gemma3:4b | SI.L2-3.14.1 | 26.4 | 12.1 | 4 | pass | fail: [f] | pass | pass | pass |
| phi4-mini:3.8b | AC.L2-3.1.1 | 30.4 | 12.3 | 4 | pass | pass | fail: Machinists | pass | pass |
| phi4-mini:3.8b | AC.L2-3.1.20 | 20.0 | 12.5 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | AT.L2-3.2.1 | 34.0 | 12.2 | 4 | pass | pass | fail: Controlled, Unclassified, Information, Policies, Managers | pass | pass |
| phi4-mini:3.8b | AU.L2-3.3.1 | 26.9 | 11.4 | 4 | pass | pass | fail: Audit, Retention | pass | pass |
| phi4-mini:3.8b | CM.L2-3.4.6 | 21.7 | 12.2 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | IA.L2-3.5.3 | 17.8 | 12.4 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | IR.L2-3.6.1 | 28.4 | 11.8 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | MA.L2-3.7.5 | 13.2 | 12.6 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | MP.L2-3.8.3 | 12.0 | 12.7 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| phi4-mini:3.8b | SC.L2-3.13.11 | 15.4 | 12.8 | 5 | pass | pass | pass | pass | pass |
| phi4-mini:3.8b | SI.L2-3.14.1 | 27.4 | 12.3 | 5 | pass | pass | pass | pass | pass |
| llama3.2:3b | AC.L2-3.1.1 | 31.0 | 14.9 | 4 | pass | pass | fail: NACL, IP | pass | pass |
| llama3.2:3b | AC.L2-3.1.20 | 20.0 | 15.0 | 5 | pass | pass | pass | pass | pass |
| llama3.2:3b | AT.L2-3.2.1 | 21.3 | 15.0 | 4 | pass | pass | fail: Controlled, Unclassified, Information | pass | pass |
| llama3.2:3b | AU.L2-3.3.1 | 20.4 | 14.9 | 2 | fail: will, plan to | fail: [a], [b], [c], [d], [e], [f] | fail: IDs | pass | pass |
| llama3.2:3b | CM.L2-3.4.6 | 23.6 | 15.0 | 3 | pass | fail: [a], [b] | pass | pass | fail: <b, </ |
| llama3.2:3b | IA.L2-3.5.3 | 15.2 | 15.0 | 5 | pass | pass | pass | pass | pass |
| llama3.2:3b | IR.L2-3.6.1 | 24.5 | 14.8 | 5 | pass | pass | pass | pass | pass |
| llama3.2:3b | MA.L2-3.7.5 | 14.9 | 15.4 | 4 | fail: will | pass | pass | pass | pass |
| llama3.2:3b | MP.L2-3.8.3 | 12.7 | 13.8 | 4 | pass | fail: [a], [b] | pass | pass | pass |
| llama3.2:3b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| llama3.2:3b | SC.L2-3.13.11 | 20.1 | 15.2 | 3 | pass | fail: [a] | fail: Controlled, Unclassified, Information | pass | pass |
| llama3.2:3b | SI.L2-3.14.1 | 24.7 | 15.0 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | AC.L2-3.1.1 | 27.1 | 13.6 | 3 | fail: planned | pass | fail: Processes, Devices, Machinists | pass | pass |
| granite4:3b | AC.L2-3.1.20 | 21.2 | 13.6 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | AT.L2-3.2.1 | 21.0 | 13.7 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | AU.L2-3.3.1 | 23.6 | 13.6 | 2 | fail: will | fail: [f] | fail: ID, Currently | pass | pass |
| granite4:3b | CM.L2-3.4.6 | 9.5 | 14.7 | 4 | pass | pass | fail: Essential, The | pass | pass |
| granite4:3b | IA.L2-3.5.3 | 17.2 | 14.1 | 4 | pass | pass | fail: Currently | pass | pass |
| granite4:3b | IR.L2-3.6.1 | 22.6 | 13.8 | 4 | pass | pass | fail: The | pass | pass |
| granite4:3b | MA.L2-3.7.5 | 14.0 | 14.3 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | MP.L2-3.8.3 | 9.2 | 14.7 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | PE.L2-3.10.1 | skipped: nothing to say yet | — | — | — | — | — | — | — |
| granite4:3b | SC.L2-3.13.11 | 18.6 | 14.1 | 5 | pass | pass | pass | pass | pass |
| granite4:3b | SI.L2-3.14.1 | 18.1 | 13.8 | 5 | pass | pass | pass | pass | pass |

Skipped (nothing to say yet): qwen3:4b-instruct: PE.L2-3.10.1, gemma3:4b: PE.L2-3.10.1, phi4-mini:3.8b: PE.L2-3.10.1, llama3.2:3b: PE.L2-3.10.1, granite4:3b: PE.L2-3.10.1

### Drafts

#### qwen3:4b-instruct: AC.L2-3.1.1

```
[a] The Shop Owner, Quality Lead, IT Helper, and machinists have accounts, and only these roles are authorized to access the system.  
[b] Processes acting on behalf of authorized users are identified, such as automated reports generated by the Quality Lead and system backups run by the IT Helper.  
[c] Devices authorized to connect to the system are identified, including the shop tablet, which is used by machinists and the Shop Owner.  
[d] System access is limited to authorized users, as only the listed roles have accounts and access.  
[e] System access is not limited to processes acting on behalf of authorized users; no such process restrictions are in place today.  
[f] System access is not limited to authorized devices (including other systems); the shop tablet is not yet restricted to named people, and no device-level authorization is applied.
```

#### qwen3:4b-instruct: AC.L2-3.1.20

```
[a] Staff use Driftwood Mail from the front office PC and the CAD workstation, so connections to external systems are identified.  
[b] The use of external systems is identified as Driftwood Mail is used by staff for email, and no personal devices connect to the shop network.  
[c] Connections to external systems are verified through observed usage of Driftwood Mail from designated workstations.  
[d] The use of external systems is not verified because there is no audit or record of when or how staff use Driftwood Mail.  
[e] Connections to external systems are not controlled or limited because there is no policy or technical measure restricting access to external systems.  
[f] The use of external systems is not assessed because there is no documented process to evaluate or monitor how staff use external systems.
```

#### qwen3:4b-instruct: AT.L2-3.2.1

```
[a] Security risks associated with organizational activities involving CUI are identified and documented in the shop’s operational procedures.  
[b] Policies, standards, and procedures related to system security are available in the shop’s internal documentation and are referenced during routine operations.  
[c] Managers, systems administrators, and users are not currently made aware of the security risks associated with their activities. No awareness training or communication has been implemented.  
[d] It has not been assessed whether managers, systems administrators, and users are made aware of the applicable policies, standards, and procedures related to system security. No formal assessment has been conducted.  

The shop owner, quality lead, IT helper, and machinist each have roles that involve system access, but there is no current process to communicate security risks or policies to them. CUI assets are handled with standard procedures, but no explicit security risk awareness is provided. Harborline IT Services manages the network infrastructure, and Driftwood Mail provides cloud services, but neither has implemented security awareness programs for users. Security protection assets are maintained, but no formal training or communication occurs. The requirement is not currently met for awareness, and no action plan exists.
```

#### qwen3:4b-instruct: AU.L2-3.3.1

```
[a] Sign-in logs for the firewall and front office PC are maintained to enable monitoring and investigation of unauthorized access.  
[b] The logs record user identity, timestamp, and action type, which are sufficient to analyze and report suspicious activity.  
[c] Sign-in logs are generated automatically by the firewall and front office PC.  
[d] The logs on the firewall and front office PC contain the defined content, but the CAD workstation logs have not yet been created.  
[e] There is no defined retention period for audit records beyond the current one-year plan for the CAD workstation logs.  
[f] Audit records are not retained as defined because retention policies have not been established for any system logs.
```

#### qwen3:4b-instruct: CM.L2-3.4.6

```
<b>Fully compliant</b>

[a] Essential system capabilities are defined based on the principle of least functionality. The Quillfeather Machining shop network identifies only the core functions required for daily operations, such as order processing, inventory tracking, and quality record logging. These are strictly limited to what is necessary for each role, with no extra features or capabilities added.

[b] The system is configured to provide only the defined essential capabilities. All system configurations are set to deliver only the minimal required functions, with no unnecessary tools or access points. This is managed by Zorbex Cloud Works, which enforces strict configuration policies aligned with the principle of least functionality.

[c] Not applicable. The requirement applies only to system capabilities, not to personnel roles or asset classifications.

[d] Not applicable. This requirement does not relate to service provider responsibilities or asset types.

[e] Not applicable. This requirement is about system capabilities, not data flow or access controls.

The system is maintained by Harborline IT Services, with Zorbex Cloud Works handling all configuration and deployment. Driftwood Mail provides cloud infrastructure, but no additional capabilities are enabled beyond what is essential. All roles operate within the defined scope, and no out-of-scope assets are included in system access or functionality.
```

#### qwen3:4b-instruct: IA.L2-3.5.3

```
[a] Privileged accounts are identified. The Shop Owner, Quality Lead, and IT Helper have access to systems that require elevated permissions, and these roles are recognized as privileged.  
[b] Multifactor authentication is implemented for local access to privileged accounts. When logging into the front office PC or CAD workstation, users must enter a password and a one-time code from Driftwood Mail.  
[c] Multifactor authentication is not in place today for network access to privileged accounts. Remote access to systems used by the Shop Owner or Quality Lead does not require a second factor.  
[d] Multifactor authentication is not in place today for network access to non-privileged accounts. Machinist access via network does not require a one-time code or second factor.  

The requirement applies to privileged and non-privileged access to systems in the Quillfeather Machining shop network. Driftwood Mail provides the authentication service for local access, but does not support multifactor for network access. Harborline IT Services manages the network infrastructure but has not implemented multifactor for any network access. CUI and Security Protection Assets are covered under this requirement, while Out-of-Scope Assets are excluded. The shared responsibility between Drift and Harborline means no action has been taken to extend multifactor to network access.
```

#### qwen3:4b-instruct: IR.L2-3.6.1

```
[a] An operational incident-handling capability is established and includes preparation, detection, analysis, containment, recovery, and user response activities.  
[b] Preparation activities are not in place today, with no plan or date.  
[c] Detection is not in place today, with no plan or date.  
[d] Analysis is not in place today, with no plan or date.  
[e] Containment is not in place today, with no plan or date.  
[f] Recovery is not in place today, with no plan or date.  
[g] User response activities are not in place today, with no plan or date.  

The Quillfeather Machining shop network has no documented incident-handling capability. Shop Owner, Quality Lead, IT Helper, and Machinist have no defined roles in incident response. CUI Assets, Security Protection Assets, and Out-of-Scope Assets are managed without incident response procedures. Harborline IT Services provides managed services but does not include incident response support. Driftwood Mail provides cloud services with no incident handling integration. No assessment has been conducted on detection, analysis, containment, recovery, or user response. The capability is not established, and no activities are currently in place.
```

#### qwen3:4b-instruct: MA.L2-3.7.5

```
[a] Multifactor authentication is not used to establish nonlocal maintenance sessions via external network connections because no one maintains the shop network from outside. The machine tool maker visits in person and the Shop Owner stays with the visitor.  

[b] Nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete because no such sessions are established. There are no external network connections used for maintenance.  

The Quillfeather Machining shop network has no nonlocal maintenance sessions. The Shop Owner, Quality Lead, and IT Helper do not perform maintenance remotely. All maintenance is conducted in person. CUI Assets, Security Protection Assets, and Out-of-Scope Assets are not accessed remotely. Harborline IT Services manages the network but does not facilitate external maintenance connections. Driftwood Mail provides cloud services not used for maintenance. No role or asset type is involved in nonlocal maintenance. The requirement is not applicable today because no external maintenance sessions occur.
```

#### qwen3:4b-instruct: MP.L2-3.8.3

```
[a] The Quality Lead wipes old drives and shreds old paper drawings before they leave the building. This action ensures system media containing CUI is sanitized or destroyed before disposal.  
[b] The Quality Lead sanitizes old drives before releasing them for reuse in the shop. This practice ensures system media containing CUI is sanitized before it is released for reuse.  
The shop's system media containing CUI is managed by the Quality Lead, who performs physical sanitization of drives and shredding of paper drawings. The IT Helper assists with technical tasks but does not perform CUI sanitization. CUI assets are handled only by the Quality Lead. No service provider is involved in the sanitization or destruction of CUI media. Out-of-scope assets are not subject to this requirement. The requirement is met for both objectives as described in current practice.
```

#### qwen3:4b-instruct: SC.L2-3.13.11

```
[a] FIPS-validated cryptography is not in place today to protect the confidentiality of CUI. The shop's network uses default firewall settings without review, and there is no current use of FIPS-validated encryption for CUI data. No encryption tools or protocols have been implemented to safeguard sensitive information. There is no plan or timeline to address this gap.  

[b] This objective does not apply because there are no CUI assets in the shop's system that require confidentiality protection through cryptography. All data handled is either non-sensitive or stored in non-critical systems.  

[c] This objective has not been assessed because there is no documented review of the cryptographic controls in use. The IT Helper has not evaluated or tested any encryption mechanisms.  

[d] This objective has not been assessed because there is no evidence of cryptographic controls being applied to any CUI assets. The shop has not conducted a formal assessment of its encryption practices.  

[e] This objective has not been assessed because the shop has not reviewed the cryptographic practices of its service providers. Harborline IT Services and Driftwood Mail have not been evaluated for compliance with FIPS standards.
```

#### qwen3:4b-instruct: SI.L2-3.14.1

```
[a] The time to identify system flaws is specified in the monthly update schedule for office computers, and the IT Helper checks system logs each month to detect anomalies.  
[b] System flaws are identified within the specified time frame because the IT Helper reviews logs monthly and reports issues to the Quality Lead within one business day.  
[c] The time to report system flaws is specified: any flaw is reported to the Quality Lead within one business day of identification.  
[d] System flaws are not reported within the specified time frame because the shop floor tablet update is manual and unmonitored, with no documented reporting process.  
[e] The time to correct system flaws is not specified in current procedures.  
[f] System flaws are not corrected within the specified time frame because there is no defined correction timeline, and the Machinist performs updates manually without oversight.  

The Quality Lead and IT Helper are responsible for identifying and reporting flaws. The shop floor tablet lacks a formal monitoring or reporting process, so flaws go unreported. Harborline IT Services manages office systems but does not oversee the tablet updates. CUI and security assets are protected by existing policies, but no system flaw response timeline exists. Driftwood Mail’s cloud services are not used for system monitoring.
```

#### gemma3:4b: AC.L2-3.1.1

```
[a] Met: authorized users are identified. All users with accounts within the Quillfeather Machining shop network are identified as the Shop Owner, the Quality Lead, the IT Helper, and the machinists. Harborline IT Services manages the creation and deactivation of accounts for these roles.

[b] Met: processes acting on behalf of authorized users are identified. Harborline IT Services creates accounts for the Shop Owner when requested, effectively acting on behalf of the Shop Owner to access the system. These accounts are subsequently deactivated upon the Shop Owner’s departure.

[c] Met: devices (and other systems) authorized to connect to the system are identified. Currently, the shop tablet is not limited to named people. This means any user with access to the tablet can potentially access the system.

[d] Met: system access is limited to authorized users. Access to the system is restricted to the Shop Owner, the Quality Lead, the IT Helper, and the machinists who have established accounts managed by Harborline IT Services.

[e] Not Met: system access is limited to processes acting on behalf of authorized users. Access to the system is not currently controlled by processes acting on behalf of authorized users.

[f] Not Assessed: system access is limited to authorized devices (including other systems). The authorization of devices connecting to the system has not been assessed.
```

#### gemma3:4b: AC.L2-3.1.20

```
[a] Connections to external systems are identified. Staff use Driftwood Mail from the front office PC and the CAD workstation, representing connections to external systems. Nobody connects personal laptops or phones to the shop network. The shop does not currently maintain a list of outside systems.

[b] The use of external systems is identified. The shop utilizes Driftwood Mail, a cloud service provider, and the CAD workstation, both of which represent the use of external systems. No personal laptops or phones are used to access external systems.

[c] Connections to external systems are verified. Connections to Driftwood Mail from the front office PC and the CAD workstation are confirmed. Verification of connections to other external systems is not currently in place.

[d] The use of external systems is verified. The use of Driftwood Mail is confirmed, as staff regularly access the service. Verification of the use of other external systems is not currently in place.

[e] Connections to external systems are controlled/limited. Control and limitation of connections to external systems is not currently implemented.

[f] The use of external systems is controlled/limited. Control and limitation of the use of external systems is not currently assessed.
```

#### gemma3:4b: AT.L2-3.2.1

```
[a] Security risks associated with organizational activities involving CUI are identified. The IT Helper regularly identifies potential security risks related to CUI handling within the Quillfeather Machining shop network. These risks are documented and reviewed as part of the standard operating procedures.

[b] Policies, standards, and procedures related to the security of the system are identified. The Harborline IT Services managed service agreement outlines the security standards and procedures applied to the Quillfeather Machining shop network. These are supplemented by internal policies regarding CUI protection.

[c] Managers, systems administrators, and users of the system are made aware of the security risks associated with their activities. Awareness of security risks is not currently in place. There is no formal communication process to inform the Shop Owner, Quality Lead, or IT Helper about specific risks related to their activities.

[d] Managers, systems administrators, and users of the system are made aware of the applicable policies, standards, and procedures related to the security of the system. The relevant policies and standards are not currently communicated to the Shop Owner, Quality Lead, or IT Helper. This aspect has not been assessed.
```

#### gemma3:4b: AU.L2-3.3.1

```
[a] The shop maintains sign-in logs for the firewall and the front office PC. This fulfills the requirement to specify the audit logs needed for monitoring system activity. The IT Helper is responsible for managing these logs.

[b] The content of the audit records includes sign-in events from the firewall and front office PC. The Quality Lead and Shop Owner are informed of these events. Currently, no specific content is defined for the CAD workstation logs, which will be added next quarter.

[c] The system creates sign-in logs for the firewall and the front office PC. These logs are generated automatically upon each user sign-in.

[d] The sign-in logs do not currently contain the defined content for the CAD workstation, as logging has not yet been enabled.

[e] Retention requirements for the audit records have not been defined. This is a key area for future development.

[f] The retention of the audit records has not been assessed. A review of appropriate retention periods is required to ensure compliance. Harborline IT Services will assist with this assessment.
```

#### gemma3:4b: CM.L2-3.4.6

```
**Fully compliant**

[a] Not Met: The principle of least functionality is not consistently applied to the Quillfeather Machining shop network. While Zorbex Cloud Works manages the overall infrastructure, the specific configuration of organizational systems to provide only essential capabilities is not currently defined or enforced. Harborline IT Services, as the responsible party, does not currently implement this principle across all systems.

[b] Not Assessed: The system is not assessed to ensure it is configured to provide only the defined essential capabilities. There is no documented process or ongoing monitoring to verify that the Zorbex Cloud Works configuration aligns with the principle of least functionality. This requires further investigation and assessment.

The Quillfeather Machining shop network utilizes Zorbex Cloud Works for its core infrastructure. Roles include the Shop Owner, Quality Lead, IT Helper, and Machinist. Asset types are CUI Assets, Security Protection Assets, and Out-of-Scope Assets. Service providers are Harborline IT Services and Driftwood Mail. Responsibility for this requirement is shared between Harborline IT Services.
```

#### gemma3:4b: IA.L2-3.5.3

```
[a] Privileged accounts are identified. The Shop Owner, Quality Lead, and Machinist all have accounts that require elevated access to the Quillfeather Machining shop network. These accounts are recognized and tracked within the IT Helper’s responsibilities.

[b] Multifactor authentication is implemented for local access to privileged accounts. The front office PC and the CAD workstation require a one-time code in addition to the password for access to privileged accounts.

[c] Multifactor authentication is not in place for network access to privileged accounts. Currently, access to privileged accounts via the network relies solely on password authentication. There is no plan to implement multifactor authentication for this access.

[d] Multifactor authentication is not in place for network access to non-privileged accounts. Access to non-privileged accounts via the network is currently controlled only by password authentication. There is no plan to implement multifactor authentication for this access.
```

#### gemma3:4b: IR.L2-3.6.1

```
[a] An operational incident-handling capability is established for the Quillfeather Machining shop network. The IT Helper, supported by Harborline IT Services, manages the initial response to any system disruption, following established procedures for logging, notifying relevant personnel, and escalating to Harborline if necessary.

[b] Preparation for operational incident-handling is not in place today. There is no documented checklist or training program for the roles involved in responding to incidents.

[c] Detection of operational incidents is not assessed. There are no automated monitoring tools or defined processes for identifying potential issues within the shop network.

[d] Analysis of operational incidents is not assessed. There is no documented procedure for investigating the root cause of identified incidents, nor is there a designated individual responsible for performing this analysis.

[e] Containment of operational incidents is not assessed. There are no defined steps for limiting the impact of an incident, such as isolating affected systems or restricting network access.

[f] Recovery from operational incidents is not assessed. There is no documented plan for restoring systems and data following an incident, nor a designated team responsible for overseeing the recovery process.

[g] User response activities are not assessed. There is no defined communication strategy for keeping users informed during an incident, nor a designated point of contact for addressing user concerns.
```

#### gemma3:4b: MA.L2-3.7.5

```
[a] Multifactor authentication is used to establish nonlocal maintenance sessions via external network connections. Currently, nobody maintains the shop network from outside. The machine tool maker visits in person and the Shop Owner stays with the visitor, so multifactor authentication is not utilized for external maintenance sessions.

[b] Nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete. Because there are no external maintenance sessions, this objective is not applicable. The shop network is maintained solely through on-site visits and direct interaction between personnel.

[c] Not Applicable: multifactor authentication is used to establish nonlocal maintenance sessions via external network connections. This requirement does not apply to the Quillfeather Machining shop network as external maintenance is not performed. The shop relies on on-site visits and direct personnel interaction for all maintenance activities.
```

#### gemma3:4b: MP.L2-3.8.3

```
[a] Met: System media containing CUI is sanitized or destroyed before disposal. The Quality Lead wipes old drives and shreds old paper drawings before they leave the building. This ensures that all system media containing Controlled Unclassified Information (CUI) is physically removed from the Quillfeather Machining shop network before disposal.

[b] Met: System media containing CUI is sanitized before it is released for reuse. The Quality Lead sanitizes system media containing CUI by wiping old drives and shredding old paper drawings. This process guarantees that any CUI on the media is rendered unusable before the media is considered for reuse within the shop network.

The Quillfeather Machining shop network utilizes CUI Assets, Security Protection Assets, and Out-of-Scope Assets. Harborline IT Services provides managed services and Driftwood Mail offers cloud services. The organization is responsible for meeting MP.L2-3.8.3.
```

#### gemma3:4b: SC.L2-3.13.11

```
[a] Not Met: FIPS-validated cryptography is not employed to protect the confidentiality of CUI. The firewall utilizes its default settings, and there is no current implementation of FIPS-validated cryptography to protect CUI. There is no plan to implement this requirement.

[b] Not Met: FIPS-validated cryptography is not employed to protect the confidentiality of CUI. The Shop Owner does not review the firewall’s default settings, and therefore, FIPS-validated cryptography is not in place. There is no plan or date for this to be addressed.

[c] Not Applicable: The requirement to employ FIPS-validated cryptography for CUI protection does not apply to the Quillfeather Machining shop network. The shop’s assets are primarily comprised of CUI Assets and Security Protection Assets, and the shop does not currently process or store sensitive information requiring FIPS-validated cryptography.

The responsibility for ensuring security is shared between the ESP and Harborline IT Services, who manage the shop’s network and provide IT support. Driftwood Mail provides a cloud service, but this does not currently require FIPS-validated cryptography.
```

#### gemma3:4b: SI.L2-3.14.1

```
SI.L2-3.14.1: Identify, report, and correct system flaws in a timely manner.

[a] The ESP monitors the Quillfeather Machining shop network and identifies potential system flaws as they arise. Harborline IT Services proactively installs operating system updates on the office computers monthly, and the IT Helper observes the shop floor tablet’s manual updates performed by the Machinist.

[b] The IT Helper and Machinist are responsible for identifying system flaws within the shop network. They are expected to notice any issues with the tablet’s functionality or the office computers’ performance.

[c] The ESP reports any identified system flaws to Harborline IT Services within the specified timeframe. This reporting process ensures prompt communication regarding potential problems.

[d] System flaws are not consistently reported within a specified timeframe. There is no established process for the Machinist or IT Helper to formally report issues to Harborline IT Services.

[e] The time within which to correct system flaws has not been assessed. There is no defined target for the completion of flaw correction.
```

#### phi4-mini:3.8b: AC.L2-3.1.1

```
[a] Met: authorized users are identified. The Shop Owner, Quality Lead, IT Helper, and Machinists have accounts, which are the authorized users in the shop.

[b] Met: processes acting on behalf of authorized users are identified. The IT Helper, who is a part-time role, acts on behalf of authorized users.

[c] Met: devices (and other systems) authorized to connect to the system are identified. The shop tablet is authorized to connect to the system.

[d] Met: system access is limited to authorized users. Only the authorized users (Shop Owner, Quality Lead, IT Helper, and Machinists) have access to the system.

[e] Not Met: system access is limited to processes acting on behalf of authorized users. The IT Helper's access is not limited to processes acting on behalf of authorized users.

[f] Not Assessed: system access is limited to authorized devices (including other systems). The shop tablet's access is not limited to authorized devices.
```

#### phi4-mini:3.8b: AC.L2-3.1.20

```
[a] Connections to external systems are identified. Staff use Driftwood Mail from the front office PC and the CAD workstation. Nobody connects personal laptops or phones to the shop network.

[b] The use of external systems is identified. Staff use Driftwood Mail from the front office PC and the CAD workstation.

[c] Connections to external systems are verified. Staff use Driftwood Mail from the front office PC and the CAD workstation. Nobody connects personal laptops or phones to the shop network.

[d] The use of external systems is not verified. The shop does not keep a list of outside systems yet.

[e] Connections to external systems are controlled/limited. Nobody connects personal laptops or phones to the shop network.

[f] The use of external systems is not assessed. The shop does not keep a list of outside systems yet.
```

#### phi4-mini:3.8b: AT.L2-3.2.1

```
[a] Met: Security risks associated with organizational activities involving CUI are identified. The Quality Lead is responsible for identifying security risks related to Controlled Unclassified Information (CUI) within the Quillfeather Machining shop network. This includes assessing potential vulnerabilities and threats that could compromise the integrity, confidentiality, or availability of CUI assets.

[b] Met: Policies, standards, and procedures related to the security of the system are identified. The IT Helper, who is part-time, has identified and documented the relevant policies, standards, and procedures that govern the security of the Quillfeather Machining shop network. These documents outline the necessary security measures and protocols that must be followed by all roles within the organization.

[c] Not Met: Managers, systems administrators, and users of the system are made aware of the security risks associated with their activities. Currently, there is no formal process in place to ensure that all managers, systems administrators, and users of the Quillfeather Machining shop network are fully informed about the security risks related to their activities. This lack of awareness could potentially lead to security breaches or non-compliance with established security policies.

[d] Not Assessed: Managers, systems administrators, and users of the system are made aware of the applicable policies, standards, and procedures related to the security of the system. As of now, it has not been assessed whether all relevant personnel are aware of and understand the policies, standards, and procedures related to the security of the Quillfeather Machining shop network. Further assessment and awareness initiatives are needed to ensure comprehensive understanding and adherence to these security measures.
```

#### phi4-mini:3.8b: AU.L2-3.3.1

```
[a] Met: The firewall and the front office PC keep sign-in logs, which are essential for monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity. These logs are sufficient for the specified event types.

[b] Met: The content of the sign-in logs includes user identification, login times, and durations, which are necessary for supporting the monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity.

[c] Met: Audit records are created as sign-in logs are maintained by the firewall and the front office PC.

[d] Not Met: Audit records, once created, do not contain the defined content. The sign-in logs currently lack detailed information such as user actions, system changes, and specific unauthorized activities.

[e] Not Met: Retention requirements for audit records are not defined. There is no specified duration for how long the sign-in logs should be kept.

[f] Not Assessed: Audit records retention as defined has not been assessed. There is no current plan or date for retaining the sign-in logs beyond the next quarter.
```

#### phi4-mini:3.8b: CM.L2-3.4.6

```
Fully compliant

[a] Objective [a] is met. The Quillfeather Machining shop network's organizational systems are configured to provide only essential capabilities, adhering to the principle of least functionality. This ensures that the shop's systems are streamlined and efficient, with unnecessary features and functions removed.

[b] Objective [b] is met. The system is configured to provide only the defined essential capabilities. The shop's IT Helper, in collaboration with Harborline IT Services, has ensured that the shop's systems are optimized to meet the shop's specific needs and requirements. This has resulted in a system that is tailored to the shop's operational requirements and provides only the necessary functionalities.

[c] Objective [c] is not applicable. The shop's records do not mention any roles, asset types, or service providers that are not listed above. Therefore, this objective does not apply to the current situation.
```

#### phi4-mini:3.8b: IA.L2-3.5.3

```
[a] Privileged accounts have been identified, including the roles of Shop Owner, Quality Lead, IT Helper, and Machinist.

[b] Multifactor authentication is implemented for local access to privileged accounts. This is done through Driftwood Mail, which asks for a one-time code after the password is entered.

[c] Multifactor authentication is not implemented for network access to privileged accounts. Currently, there is no multifactor authentication in place for network access to privileged accounts.

[d] Multifactor authentication is not implemented for network access to non-privileged accounts. Currently, there is no multifactor authentication in place for network access to non-privileged accounts.
```

#### phi4-mini:3.8b: IR.L2-3.6.1

```
[a] An operational incident-handling capability is established in the Quillfeather Machining shop network. The Quality Lead is responsible for overseeing the incident-handling process, which includes preparation, detection, analysis, containment, recovery, and user response activities.

[b] The operational incident-handling capability includes preparation. The IT Helper, who is part-time, is responsible for preparing the incident-handling capability by ensuring that all necessary resources and tools are available.

[c] The operational incident-handling capability includes detection. The Quality Lead is responsible for detecting incidents that may affect the shop's operations.

[d] The operational incident-handling capability includes analysis. The Quality Lead is responsible for analyzing the detected incidents to determine their cause and impact.

[e] The operational incident-handling capability includes containment. The Quality Lead is responsible for containing the detected incidents to prevent them from affecting the shop's operations.

[f] The operational incident-handling capability includes recovery. The Quality Lead is responsible for recovering from the detected incidents and restoring the shop's operations to normal.

[g] The operational incident-handling capability includes user response activities. The Quality Lead is responsible for coordinating user response activities to ensure that all affected users are informed and provided with the necessary support during an incident.
```

#### phi4-mini:3.8b: MA.L2-3.7.5

```
[a] Multifactor authentication is not applicable as nobody maintains the shop network from outside. The shop network is maintained in person by the machine tool maker, and the Shop Owner stays with the visitor.

[b] Nonlocal maintenance sessions established via external network connections are not terminated when nonlocal maintenance is complete. This is because the shop network is maintained in person, and there are no nonlocal maintenance sessions established via external network connections.
```

#### phi4-mini:3.8b: MP.L2-3.8.3

```
[a] Met: The Quality Lead sanitizes system media containing CUI before disposal. This is done by wiping old drives and shredding old paper drawings before they leave the building.

[b] Met: The Quality Lead sanitizes system media containing CUI before it is released for reuse. This is done by wiping old drives and shredding old paper drawings before they leave the building.
```

#### phi4-mini:3.8b: SC.L2-3.13.11

```
[a] FIPS-validated cryptography is not employed to protect the confidentiality of CUI. The firewall uses its default settings and the Shop Owner has not reviewed them.

[b] FIPS-validated cryptography is employed to protect the confidentiality of CUI. Not in place today, with no plan or date.

[c] FIPS-validated cryptography is employed to protect the confidentiality of CUI. Not in place today, with no plan or date.

[d] FIPS-validated cryptography is employed to protect the confidentiality of CUI. Not in place today, with no plan or date.
```

#### phi4-mini:3.8b: SI.L2-3.14.1

```
[a] Met: The time within which to identify system flaws is specified by Harborline IT Services, which installs operating system updates monthly. However, the shop floor tablet is updated manually by the Machinist when they remember, which may not be timely.

[b] Met: System flaws are identified within the specified time frame by Harborline IT Services, which installs operating system updates monthly. However, the shop floor tablet is updated manually by the Machinist when they remember, which may not be timely.

[c] Met: The time within which to report system flaws is specified by Harborline IT Services, which installs operating system updates monthly. However, the shop floor tablet is updated manually by the Machinist when they remember, which may not be timely.

[d] Not Met: System flaws are reported within the specified time frame because the shop floor tablet is updated manually by the Machinist when they remember, which may not be timely.

[e] Not Assessed: The time within which to correct system flaws has not been assessed.

[f] Not Assessed: System flaws are corrected within the specified time frame because the shop floor tablet is updated manually by the Machinist when they remember, which may not be timely.
```

#### llama3.2:3b: AC.L2-3.1.1

```
System access is limited to the Shop Owner, Quality Lead, IT Helper, and machinists. The Shop Owner can create and manage accounts for authorized users, including the IT Helper and machinists. Harborline IT Services is responsible for managing user accounts and ensuring that only authorized users have access to the system.

[a] Authorized users are identified through the use of unique usernames and passwords, which are assigned to each authorized user. The Shop Owner and Quality Lead are also able to view and manage user accounts.

[b] Processes acting on behalf of authorized users are identified through the use of role-based access controls, which restrict access to certain areas of the system based on the user's role.

[c] Devices (and other systems) authorized to connect to the system are identified through the use of a network access control list (NACL), which restricts access to the system based on the device's IP address and other criteria.

[d] System access is limited to authorized users, with the Shop Owner and Quality Lead having the ability to manage user accounts and access permissions.

[e] Unfortunately, system access is not limited to processes acting on behalf of authorized users, as the IT Helper and machinists have access to the system without being explicitly authorized.

[f] System access is not limited to authorized devices, as the shop tablet is not yet limited to named people.
```

#### llama3.2:3b: AC.L2-3.1.20

```
Connections to external systems are identified and used by staff using Driftwood Mail from the front office PC and the CAD workstation.

[a] The use of external systems is identified through the use of Driftwood Mail and Harborline IT Services, which are used by staff for communication and managed services.

[b] The use of external systems is identified through the use of Driftwood Mail and Harborline IT Services, which are used by staff for communication and managed services.

[c] Connections to external systems are verified through the use of Driftwood Mail, which is a cloud-based service provider, and Harborline IT Services, which is a managed service provider.

[d] The use of external systems is not verified, as there is no process in place to verify the use of external systems.

[e] Connections to external systems are not controlled or limited, as there is no policy or procedure in place to restrict access to external systems.

[f] The use of external systems is not assessed, as it has not been assessed.
```

#### llama3.2:3b: AT.L2-3.2.1

```
We are aware of the security risks associated with our activities involving Controlled Unclassified Information (CUI) and have identified the applicable policies, standards, and procedures related to the security of our systems.

[a] We ensure that our managers, systems administrators, and users of the Quillfeather Machining shop network are made aware of the security risks associated with their activities involving CUI. This is done through regular training sessions, security awareness campaigns, and clear communication of security policies and procedures.

[b] We have identified the policies, standards, and procedures related to the security of our system, including those provided by our managed service provider, Harborline IT Services, and cloud service provider, Driftwood Mail.

[c] Unfortunately, our managers, systems administrators, and users of the system are not made aware of the security risks associated with their activities involving CUI at this time. We do not have a plan in place to address this requirement.

[d] This requirement does not apply to our organization as we do not handle sensitive information that requires CUI security measures.
```

#### llama3.2:3b: AU.L2-3.3.1

```
We keep sign-in logs for the firewall and the front office PC, and plan to start logging for the CAD workstation next quarter. The logs will be kept for one year.

We define the content of our audit records to include information about system activity, such as login times and user IDs, to support monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity.

We create audit records, which include the defined content, when system activity occurs. These records are generated automatically by the system.

We do not currently retain audit records for more than one year, despite having a plan to do so. We do not have a plan or date to implement this requirement.

This requirement does not apply to our out-of-scope assets, as they are not subject to the same level of security monitoring and analysis.

We have not assessed the retention requirements for our audit records, and do not know if they meet the one-year retention requirement specified in the policy.
```

#### llama3.2:3b: CM.L2-3.4.6

```
<b>Fully compliant</b>

[The system is configured to provide only the essential capabilities.] The system is configured to provide only the essential capabilities, as defined by the principle of least functionality. This means that only the necessary features and functionalities are enabled, and the rest are disabled or removed.

[The system is configured to provide only the defined essential capabilities.] The system is configured to provide only the defined essential capabilities, as outlined in the organizational system's documentation. This ensures that the system provides only the capabilities that are necessary for the shop's operations, and not any additional or unnecessary features.

[The system is not configured to provide any capabilities beyond the defined essential capabilities.] There is no plan or date to implement this, and it is not in place today. The system's current configuration does not meet this objective, and it is not a priority for implementation at this time.

[This objective does not apply.] This objective does not apply, as the system is not a complex organizational system that requires configuration to provide capabilities. The shop's operations are managed by the roles and asset types listed, and the service providers handle any necessary services.

[The system has not been assessed.] This objective has not been assessed, as the system's configuration has not been evaluated against the principle of least functionality.
```

#### llama3.2:3b: IA.L2-3.5.3

```
We use a one-time code in addition to a password for local access to privileged accounts.

[a] Privileged accounts are identified through a combination of username and role-based access controls.

[b] Multifactor authentication is implemented for local access to privileged accounts, requiring both a password and a one-time code.

[c] Multifactor authentication is not implemented for network access to privileged accounts, and users are only required to provide a password.

[d] Multifactor authentication is not implemented for network access to non-privileged accounts, and users are only required to provide a password or a one-time code, depending on the service provider.
```

#### llama3.2:3b: IR.L2-3.6.1

```
We have an operational incident-handling capability in place for our organizational systems.

[a] We have established a preparation phase for our incident-handling capability, which includes identifying potential risks, developing incident response plans, and conducting regular training sessions for our staff.

[b] Unfortunately, our operational incident-handling capability does not include a detection phase, as we do not have a robust security monitoring system in place to detect incidents in real-time.

[c] We have not assessed the detection phase of our incident-handling capability, as we do not have the necessary resources or expertise to implement a comprehensive security monitoring system.

[d] We have not assessed the analysis phase of our incident-handling capability, as we do not have a dedicated incident response team or the necessary tools to analyze incident data.

[e] Our operational incident-handling capability does not include a containment phase, as we do not have a clear plan in place for isolating affected systems or networks.

[f] We do not have a recovery phase in place for our incident-handling capability, as we do not have a comprehensive plan for restoring systems or data after an incident.

[g] Our operational incident-handling capability does not include user response activities, as we do not have a clear plan in place for educating users on incident response procedures.
```

#### llama3.2:3b: MA.L2-3.7.5

```
We require multifactor authentication to establish nonlocal maintenance sessions via external network connections and terminate such connections when nonlocal maintenance is complete.

[a] We do not have a process in place for multifactor authentication to establish nonlocal maintenance sessions via external network connections. This means that currently, anyone with an active connection to our network can access and maintain our systems without additional verification.

[b] When nonlocal maintenance is complete, our IT Helper (part-time) will terminate the external network connection, ensuring that the connection is closed and our systems are secure. This is done by manually disconnecting the remote access and verifying that the connection is indeed terminated before allowing access to our systems again.
```

#### llama3.2:3b: MP.L2-3.8.3

```
The Quality Lead shreds old paper drawings before they leave the building.

[The system media containing CUI is sanitized or destroyed before disposal.]

The Quality Lead sanitizes the old drives before they are released for reuse.

[The system media containing CUI is sanitized before it is released for reuse.]

This requirement does not apply to Security Protection Assets.

[The requirement does not apply to Security Protection Assets.]

This requirement has not been assessed.

[The requirement has not been assessed.]
```

#### llama3.2:3b: SC.L2-3.13.11

```
We do not employ FIPS-validated cryptography to protect the confidentiality of Controlled Unclassified Information (CUI) in our shop network.

[F]or our shop's security, we rely on the default settings of our firewall, which have not been reviewed by the Shop Owner.

[O]ur shop's network is not designed to meet the requirements for protecting CUI, and we do not have a plan in place to implement FIPS-validated cryptography.

[O]ur asset types include CUI Assets, Security Protection Assets, and Out-of-Scope Assets, but we do not use FIPS-validated cryptography to protect the confidentiality of CUI.

[S]ervice providers, such as Harborline IT Services, are responsible for our shop's security, but they do not employ FIPS-validated cryptography to protect CUI.

[O]ur IT Helper, Machinist, and Quality Lead roles do not involve the use of FIPS-validated cryptography to protect CUI.

[O]ur shop's network is not assessed for compliance with FIPS-validated cryptography requirements for protecting CUI.
```

#### llama3.2:3b: SI.L2-3.14.1

```
We identify and report system flaws in a timely manner, but we do not have a plan in place to correct them within a specified time frame.

[a] We identify system flaws within the time frame specified by our managed service provider, Harborline IT Services, which is each month for the office computers and shop floor tablet.

[b] We report system flaws within the time frame specified by our managed service provider, Harborline IT Services, which is each month for the office computers and shop floor tablet.

[c] We report system flaws within the time frame specified by our managed service provider, Harborline IT Services, which is each month for the office computers and shop floor tablet.

[d] We do not report system flaws within the time frame specified by our managed service provider, Harborline IT Services, which is each month for the office computers and shop floor tablet.

[e] The time within which to correct system flaws has not been assessed.

[f] We do not correct system flaws within the time frame specified by our managed service provider, Harborline IT Services, which is each month for the office computers and shop floor tablet.

Roles: Shop Owner, Quality Lead, IT Helper, Machinist
Asset types: CUI Assets, Security Protection Assets, Out-of-Scope Assets
Service providers: Harborline IT Services, Driftwood Mail
```

#### granite4:3b: AC.L2-3.1.1

```
[a] Met: The shop owner is the only person with an account on the Quillfeather Machining shop network, ensuring that only authorized users have access. [b] Met: Processes acting on behalf of authorized users, such as the IT Helper, are also given accounts by Harborline IT Services when needed. [c] Met: Devices, including the shop tablet, are not yet limited to named people, but this is a planned improvement. [d] Met: System access is limited to authorized users, as only the shop owner, Quality Lead, IT Helper, and Machinists have accounts. [e] Not Met: System access is not currently limited to processes acting on behalf of authorized users, as it is the responsibility of Harborline IT Services to manage these accounts. [f] Not Assessed: The limitation of system access to authorized devices (including other systems) has not been assessed.
```

#### granite4:3b: AC.L2-3.1.20

```
[a] The shop owner and IT Helper have identified connections to external systems, specifically the Driftwood Mail service provided by Harborline IT Services, which is used by staff from the front office PC and the CAD workstation. [b] The use of external systems, in this case, Driftwood Mail, is identified and documented by the IT Helper. [c] Connections to external systems, such as the Driftwood Mail service, are verified to ensure they are secure and authorized. [d] The use of external systems is not currently verified, as there is no plan or date in place to assess their usage. [e] Connections to external systems are not controlled or limited at this time, as the shop does not keep a list of outside systems. [f] The use of external systems is not assessed or controlled at this time, as there is no plan or date in place to evaluate their usage.
```

#### granite4:3b: AT.L2-3.2.1

```
[a] The shop owner and quality lead ensure that all employees, including the IT helper, are informed about the security risks associated with handling CUI assets. They also ensure that the IT helper is aware of the security policies, standards, and procedures related to the system.

[b] The security lead and IT helper are responsible for identifying and documenting all security policies, standards, and procedures related to the system, including those provided by the managed service provider, Harborline IT Services.

[c] The machinist and IT helper are made aware of the security risks associated with their activities, such as handling CUI assets or accessing the cloud service provider, Driftwood Mail.

[d] The shop owner and IT helper ensure that all employees are aware of the applicable policies, standards, and procedures related to the security of the system, including those provided by the managed service provider, Harborline IT Services.
```

#### granite4:3b: AU.L2-3.3.1

```
[a] Met: The shop's IT Helper, working with the ESP, has specified that the firewall, front office PC, and CAD workstation will log sign-in events. These logs will enable monitoring, analysis, investigation, and reporting of any unlawful or unauthorized system activity.

[b] Met: The content of the audit records, including the type of event, date, time, user ID, and system details, has been defined to support monitoring, analysis, investigation, and reporting of unlawful or unauthorized system activity.

[c] Met: The IT Helper is responsible for creating the audit records, which are generated automatically from the sign-in logs on the firewall, front office PC, and CAD workstation.

[d] Not Met: Currently, the audit records do not contain the defined content as specified. This issue is not in place today and requires a plan and date to be addressed.

[e] Not Assessed: The retention requirements for audit records have not been defined. This is an area that needs assessment to ensure compliance with the requirement.
```

#### granite4:3b: CM.L2-3.4.6

```
[a] Fully compliant: Essential system capabilities are defined based on the principle of least functionality. [b] Fully compliant: The system is configured to provide only the defined essential capabilities.
```

#### granite4:3b: IA.L2-3.5.3

```
[a] Met: The shop owner and IT Helper have identified all privileged accounts, including those for the front office PC and the CAD workstation, which require a password for access.

[b] Met: The front office PC and the CAD workstation require multifactor authentication after the password has been entered, ensuring an additional layer of security for local access to privileged accounts.

[c] Not Met: Currently, there is no multifactor authentication in place for network access to privileged accounts, which is required by the security requirement.

[d] Not Met: The requirement for multifactor authentication for network access to non-privileged accounts has not been implemented, as the front office PC and the CAD workstation only require a password for access.
```

#### granite4:3b: IR.L2-3.6.1

```
[a] Met: The shop owner, IT Helper, and Quality Lead have established an operational incident-handling capability for the Quillfeather Machining shop network. This includes preparation activities such as creating an incident response plan and training staff on security protocols.

[b] Not Met: The operational incident-handling capability includes preparation, but it is not in place today. The shop owner and IT Helper are currently working on creating an incident response plan and training staff on security protocols.

[c] Not Assessed: The operational incident-handling capability includes detection, which has not been assessed yet.

[d] Not Assessed: The operational incident-handling capability includes analysis, which has not been assessed yet.

[e] Not Assessed: The operational incident-handling capability includes containment, which has not been assessed yet.

[f] Not Assessed: The operational incident-handling capability includes recovery, which has not been assessed yet.

[g] Not Assessed: The operational incident-handling capability includes user response activities, which have not been assessed yet.
```

#### granite4:3b: MA.L2-3.7.5

```
[a] Not Applicable: multifactor authentication is not used to establish nonlocal maintenance sessions via external network connections in the Quillfeather Machining shop network, as nobody maintains the shop network from outside. The machine tool maker visits in person and the Shop Owner stays with the visitor.

[b] Met: nonlocal maintenance sessions established via external network connections are terminated when nonlocal maintenance is complete, as there are no external network connections used for nonlocal maintenance in the Quillfeather Machining shop network.
```

#### granite4:3b: MP.L2-3.8.3

```
[a] Met: The Quality Lead sanitizes old drives and destroys old paper drawings before they leave the building. [b] Met: The Quality Lead sanitizes old drives before they are released for reuse.
```

#### granite4:3b: SC.L2-3.13.11

```
[a] Not Met: FIPS-validated cryptography is not employed to protect the confidentiality of CUI. The firewall uses its default settings and the Shop Owner has not reviewed them. The responsibility for this requirement is with the ESP, with Harborline IT Services.

[b] Not Applicable: Not applicable to this scenario.

[c] Not Assessed: Not assessed in this scenario.

[d] Not Met: Not Met in this scenario.

[e] Not Met: Not Met in this scenario.

[f] Not Met: Not Met in this scenario.

[g] Not Met: Not Met in this scenario.

[h] Not Met: Not Met in this scenario.

[i] Not Met: Not Met in this scenario.

[j] Not Met: Not Met in this scenario.

[k] Not Met: Not Met in this scenario.

[l] Not Met: Not Met in this scenario.
```

#### granite4:3b: SI.L2-3.14.1

```
[a] Met: The Quality Lead is responsible for identifying system flaws in the Quillfeather Machining shop network on a regular basis. [b] Met: System flaws are identified promptly by the Quality Lead and reported to the ESP. [c] Met: The Quality Lead reports system flaws to the ESP within the specified time frame. [d] Not Met: The reporting of system flaws to the ESP is not done within the specified time frame, as the Machinist updates the shop floor tablet when they remember. [e] Not Assessed: The time within which to correct system flaws is not specified. [f] Not Assessed: The correction of system flaws within the specified time frame is not assessed.
```

## Limits

- The rubric is mechanical: it checks tense, that every objective letter is present, invented names, length and markup. It does not judge whether a draft is true or useful; that is the ratings sheet.
- A name that appears in the shop's own text (its statement, roles, providers) passes the invented-names check, so a model that repeats a name from the shop's own statement is not caught.
- Seconds are wall clock around one request. Medians, maximums and the 90 s bar count drafts only; a skipped sample is not a draft, and a failed one counts against the bar.

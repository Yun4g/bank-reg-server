Current System Overview and Required Changes
The current system is designed to monitor financial regulators, process their publications, generate AI-powered briefings, and distribute those briefings through email.

However, most of the implementation is currently built around a single organisation (Access Bank). To support multiple banks (tenants), the system needs to become tenant-aware.

Below is a breakdown of the current implementation, the gaps, and what needs to change.
1. Regulator Subscription Per Bank
Current implementation:
- Tenants can subscribe to regulators through the tenant_regulators table.
- However, when the system runs, it does not consider which tenant subscribed to which regulator.
- Runs are not associated with individual tenants.
Required change:
- Each tenant should only receive publications from regulators they have subscribed to.
- The backend should use the tenant's subscriptions when deciding which regulators to process.
2. Email Recipients Per Tenant
Current implementation:
- Email recipients are configured through environment variables such as GROUP_RECIPIENTS and GROUP_CC.
- There is also a hardcoded SUBSIDIARY_MAILBOXES configuration in app.config.ts.
Required change:
- Store email recipients in the database for each tenant.
- Each tenant should have its own list of primary recipients (TO) and copied recipients (CC).
- When sending briefings, the system should retrieve the appropriate recipients based on the tenant.
3. Support for More Regulators
Current implementation:
- There are 16 foreign regulators hardcoded in regulators.config.ts.
- The Central Bank of Nigeria (CBN) is not included.
Required change:
- Expand the regulator list to include other relevant regulators, including the CBN.
- Consider moving regulator configurations into the database so that new regulators can be added without modifying the source code.
4. AI Briefings Per Bank
Current implementation:

- The Claude AI prompts in ai.service.ts (lines 26 and 113) contain hardcoded references to:
- A Nigerian bank.
- Group Internal Audit.
- A specific subsidiary.
Required change:
- Make the AI prompts dynamic.
- Each briefing should use the tenant's name, business context, department, and relevant subsidiary information.
- This will allow different banks to receive briefings written specifically for their organisations.
5. Email Branding Per Bank
Current implementation:

- Email branding, including Access Bank's name and colours, is hardcoded in app.config.ts and the email builder.

Required change:
- Store branding information for each tenant.
- This should include the organisation's name, logo, primary colour, secondary colour, and other relevant branding details.
- The email builder should dynamically apply the branding associated with the tenant receiving the briefing.
6. Publication Tracking Per Tenant
Current implementation:
- The system uses a shared seen_<regulator>.json file to track publications that have already been processed.
- This means all tenants share the same publication history.
Required change:
- Decide whether publication tracking should remain global or become tenant-specific.
- If every tenant receives every publication from a regulator, global tracking may be sufficient.
- However, if tenants have different regulator subscriptions or publication filters, tracking may need to be maintained separately for each tenant.
7. Run History Per Tenant
Current implementation:
- The runs database table does not have a tenant_id column.
- The /runs endpoint returns run history without filtering by tenant.
Required change:
- Associate every run with a tenant using a tenant_id foreign key.
- Update the /runs endpoint to return only the authenticated tenant's run history.
- Ensure tenants cannot access another tenant's execution history.
8. Tenant-Based Access Control
Current implementation:
- The backend currently validates requests using an API token.
- The frontend determines which regulators a user can see.
- The backend does not independently enforce the user's tenant subscriptions.
Required change:
- The backend should identify the tenant from the authenticated user's session.
- Regulator access should be validated on the backend using the tenant's subscriptions.
- The frontend should only display the information, while the backend remains responsible for enforcing permissions.
9. Scheduling and Automation
Current implementation:
- GitHub Actions handles scheduling.
- There is a separate workflow for each regulator.
- The workflows still execute the existing Python script.
Required change:
- Introduce an in-app scheduler.
- The scheduler should identify active tenants and their subscribed regulators.
- It should automatically process publications for the appropriate tenants.
- This would make it easier to support multiple banks without creating separate GitHub Actions workflows for each regulator or tenant.

Overall Objective
The goal is to transform the existing Access Bank-specific regulatory monitoring application into a multi-tenant regulatory intelligence platform.

Each bank should have its own configuration, subscriptions, recipients, branding, AI-generated briefings, run history, and access permissions.

At the same time, the platform should be able to share common infrastructure, such as regulator publication feeds, scraping services, AI processing, and scheduling.

In simple terms: One platform, multiple banks, with each bank receiving regulatory intelligence tailored to its own requirements without accessing another bank's data.












Current System Overview and Required Changes
The current system is designed to monitor financial regulators, process their publications, generate AI-powered briefings, and distribute those briefings through email.

However, most of the implementation is currently built around a single organisation (Access Bank). To support multiple banks (tenants), the system needs to become tenant-aware.

Below is a breakdown of the current implementation, the gaps, and what needs to change.
1. Regulator Subscription Per Bank
Current implementation:
- Tenants can subscribe to regulators through the tenant_regulators table.
- However, when the system runs, it does not consider which tenant subscribed to which regulator.
- Runs are not associated with individual tenants.
Required change:
- Each tenant should only receive publications from regulators they have subscribed to.
- The backend should use the tenant's subscriptions when deciding which regulators to process.
2. Email Recipients Per Tenant
Current implementation:
- Email recipients are configured through environment variables such as GROUP_RECIPIENTS and GROUP_CC.
- There is also a hardcoded SUBSIDIARY_MAILBOXES configuration in app.config.ts.
Required change:
- Store email recipients in the database for each tenant.
- Each tenant should have its own list of primary recipients (TO) and copied recipients (CC).
- When sending briefings, the system should retrieve the appropriate recipients based on the tenant.
3. Support for More Regulators
Current implementation:
- There are 16 foreign regulators hardcoded in regulators.config.ts.
- The Central Bank of Nigeria (CBN) is not included.
Required change:
- Expand the regulator list to include other relevant regulators, including the CBN.
- Consider moving regulator configurations into the database so that new regulators can be added without modifying the source code.
4. AI Briefings Per Bank
Current implementation:

- The Claude AI prompts in ai.service.ts (lines 26 and 113) contain hardcoded references to:
- A Nigerian bank.
- Group Internal Audit.
- A specific subsidiary.
Required change:
- Make the AI prompts dynamic.
- Each briefing should use the tenant's name, business context, department, and relevant subsidiary information.
- This will allow different banks to receive briefings written specifically for their organisations.
5. Email Branding Per Bank
Current implementation:

- Email branding, including Access Bank's name and colours, is hardcoded in app.config.ts and the email builder.

Required change:
- Store branding information for each tenant.
- This should include the organisation's name, logo, primary colour, secondary colour, and other relevant branding details.
- The email builder should dynamically apply the branding associated with the tenant receiving the briefing.
6. Publication Tracking Per Tenant
Current implementation:
- The system uses a shared seen_<regulator>.json file to track publications that have already been processed.
- This means all tenants share the same publication history.
Required change:
- Decide whether publication tracking should remain global or become tenant-specific.
- If every tenant receives every publication from a regulator, global tracking may be sufficient.
- However, if tenants have different regulator subscriptions or publication filters, tracking may need to be maintained separately for each tenant.
7. Run History Per Tenant
Current implementation:
- The runs database table does not have a tenant_id column.
- The /runs endpoint returns run history without filtering by tenant.
Required change:
- Associate every run with a tenant using a tenant_id foreign key.
- Update the /runs endpoint to return only the authenticated tenant's run history.
- Ensure tenants cannot access another tenant's execution history.
8. Tenant-Based Access Control
Current implementation:
- The backend currently validates requests using an API token.
- The frontend determines which regulators a user can see.
- The backend does not independently enforce the user's tenant subscriptions.
Required change:
- The backend should identify the tenant from the authenticated user's session.
- Regulator access should be validated on the backend using the tenant's subscriptions.
- The frontend should only display the information, while the backend remains responsible for enforcing permissions.
9. Scheduling and Automation
Current implementation:
- GitHub Actions handles scheduling.
- There is a separate workflow for each regulator.
- The workflows still execute the existing Python script.
Required change:
- Introduce an in-app scheduler.
- The scheduler should identify active tenants and their subscribed regulators.
- It should automatically process publications for the appropriate tenants.
- This would make it easier to support multiple banks without creating separate GitHub Actions workflows for each regulator or tenant.

Overall Objective
The goal is to transform the existing Access Bank-specific regulatory monitoring application into a multi-tenant regulatory intelligence platform.

Each bank should have its own configuration, subscriptions, recipients, branding, AI-generated briefings, run history, and access permissions.

At the same time, the platform should be able to share common infrastructure, such as regulator publication feeds, scraping services, AI processing, and scheduling.

In simple terms: One platform, multiple banks, with each bank receiving regulatory intelligence tailored to its own requirements without accessing another bank's data.




a tanant should be able to  subscribe to one or more regulator so incase they have branches in other countries , and then assign multiple emails for those different regulators they subscribe to



Email Recipients Per Tenant
Current implementation:
- Email recipients are configured through environment variables such as GROUP_RECIPIENTS and GROUP_CC.
- There is also a hardcoded SUBSIDIARY_MAILBOXES configuration in app.config.ts.
Required change:
- Store email recipients in the database for each tenant.
- Each tenant should have its own list of primary recipients (TO) and copied recipients (CC).
- When sending briefings, the system should retrieve the appropriate recipients based on the tenant.


the first rule is to seperate what we collect from the tanat in onboarding from the technical rules your system uses to process regulatory publications



WHAT AM I COLLECTING FROM THE BANK AND HOW IT WILL BE USED 

Country : Nigeria

Subsidiary / legal entity :  Access Bank  Limited

Regulator : Central Bank Of Nigeria

Publication languageEnglish




Notification recipients
Compliance email 
addresscompliance@example.com

Additional email 
addressesregulatory@example.com



All this are Illustrative values only; the bank supplies its actual details


The tanant does not fill in 

feeds

listingPage

listingAnchorPattern

listingTableMode

listingTitleCellMarker

stateFile

flagColors

readScanned

hardExcludeKeywords

noiseKeywords

instrumentKeywords



A regulator's website does not publish only regulatory documents. It may also publish:
- Job vacancies.
- Scholarships.
- Speeches.
- Economic statistics.
- Monetary policy updates.
- Procurement notices.
- Regulatory circulars.
- Banking guidelines.
- Directives.
- Compliance requirements.

so The keywords will aid the  application decide which publications are relevant to banking regulation and which publications should be ignored



Your monitoring engine needs a way to distinguish these publications.




hardExcludeKeywords — reject immediately
These are words or phrases that indicate a publication should not be processed further.


hardExcludeKeywords: [
  'scholarship',
  'memorial lecture',
  'vacancy',
  'aptitude test',
  'internship',
  'mnada',
  'commemorative coin',
]



noiseKeywords — filter out common irrelevant publications
These are words or phrases that frequently appear in publications that are not useful for the bank's regulatory monitoring purpose.

noiseKeywords: [
  'monetary policy committee',
  'exchange rate',
  'treasury bill',
  'treasury bond',
  'scholarship',
  'recruitment',
  'tender',
  'procurement',
]



instrumentKeywords — identify potentially relevant regulatory publications
These are positive indicators.
They help your application identify documents that may contain regulatory requirements or instructions.


instrumentKeywords: [
  'circular',
  'directive',
  'guideline',
  'regulation',
  'notice',
  'framework',
  'licence',
  'prudential',
  'aml',
  'cft',
  'supervis',
  'capital',
  'basel',
  'compliance',
]





we are using global default keywords, regulator-specific keywords, and optional tenant-specific custom rules.


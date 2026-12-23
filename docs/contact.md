<!-- docs/contact.md -->

# Contact form

The About dialog's **Contact Us** button opens a form with Name, Email, optional Subject and Message. **Send message** submits directly to Web3Forms for email delivery.

The form shows sending, success and error states, prevents duplicate submissions, and retains the current draft when a request fails. Success or closing the dialog clears the draft. Closing also aborts pending work.

## Privacy and delivery

Form values leave the device only when the visitor submits. They are sent to `https://api.web3forms.com/submit`; they are not stored in Simple STT History, workspace storage or telemetry.

Simple STT reports success only after an HTTP-success response containing `success: true`. Missing configuration, an invalid response, a network failure or a provider error never counts as delivery. Web3Forms accepting a submission is separate from the recipient's email system placing it in an inbox.

The form requests `autocomplete="off"`, but the browser controls its own saved-entry policies. A hidden website field acts as a basic bot trap. It is not a CAPTCHA.

## Configure a deployment

1. Create an access key for the intended contact inbox at [Web3Forms](https://web3forms.com/).
2. Set `VITE_WEB3FORMS_ACCESS_KEY` in the project's untracked `.env.local` or build environment.
3. Start the development process with that environment, or rebuild the distribution that should contain the changed value.

Vite includes this value in client code. Web3Forms describes its access key as a [public form identifier](https://docs.web3forms.com/getting-started/faq), so use the recipient-specific form key rather than a secret service credential.

The shared contact implementation is used wherever the contact surface is included. A generated distribution keeps the value present when it was built. Without a configured key, the form reports that it is unavailable and
the Send action is disabled. Official direct and store releases require
the form identifier to be present in every built distribution.

The deployed page must be able to reach the HTTPS submission endpoint under its browser, network and content-security policies. Offline use cannot deliver a contact message. A build or mocked request check does not establish real email delivery.

## Fields and validation

| Field | Rule |
| --- | --- |
| Name | Required; up to 120 characters. |
| Email | Required; valid email shape, up to 254 characters. |
| Subject | Optional; one line, up to 120 characters. |
| Message | Required; up to 4,000 characters. |

Email validates on blur. Once its error is visible, editing revalidates it and clears the error when valid. Other fields validate on Submit. The blank Subject remains blank in the form; the submitted payload uses `Simple STT inquiry`.

## Request contract

`lib/features/contact.js` validates and sends JSON with `access_key`, `from_name`, `name`, `email`, `subject`, `message` and `botcheck`. `from_name` identifies the Simple STT contact form.

For provider-specific setup or delivery problems, see the official [Web3Forms installation guide](https://docs.web3forms.com/getting-started/installation) and [troubleshooting guide](https://docs.web3forms.com/getting-started/troubleshooting).

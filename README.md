# MageOS Turnstile for Hyvä

Hyvä storefront support for the `mageos_turnstile` captcha type of [`mage-os/module-turnstile`](https://github.com/mage-os-lab/module-turnstile). Every Hyvä form that already supports reCAPTCHA through `Hyva\Theme\ViewModel\ReCaptcha` renders Cloudflare Turnstile when its type in **Stores > Configuration > Security > Google reCAPTCHA Storefront** is set to Turnstile. Google types keep working on the same page.

Verified with Mage-OS 4.1.0, `hyva-themes/magento2-theme-module` 1.5.5 and `hyva-themes/magento2-default-theme` 1.5.5. Hyvä Checkout is not supported.

## Install

Neither this package nor `mage-os/module-turnstile` has a release or is on Packagist yet, so add both GitHub repositories first:

```bash
composer config repositories.turnstile vcs https://github.com/mage-os-lab/module-turnstile
composer config repositories.turnstile-hyva vcs https://github.com/mage-os-lab/module-turnstile-hyva
composer require "mage-os/module-turnstile:dev-main as 1.0.0" mage-os/module-turnstile-hyva:dev-main
bin/magento module:enable MageOS_TurnstileHyva
bin/magento setup:upgrade
```

No Tailwind build step is needed; the module ships no CSS.

## How it works

- `view/frontend/layout/hyva_default.xml` declares the blocks Hyvä looks up by type: `recaptcha_input_field_mageos_turnstile` (widget container) and `recaptcha_validation_mageos_turnstile` (the JavaScript fragment Hyvä inserts into the form's `submitForm()`), plus one loader block in `before.body.end`. The loader adds `turnstile.js` only when at least one form type under `recaptcha_frontend/type_for` is set to Turnstile. It then loads on every Hyvä page, because JavaScript can insert a form later, for example when the cart refreshes.
- The container carries its options as a `data-mageos-turnstile` JSON attribute. There is no inline script, so the templates need no CSP nonce or hash and work on the default and the CSP theme alike.
- `view/frontend/web/js/turnstile.js` is the only script. It adds one `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` script per page, or reuses `window.turnstile` or an api.js tag that is already there. A slow api.js is never requested twice; a new script is added only after failure or removal. Widgets are rendered with `turnstile.render()`:
  - on page load for a visible form whose widget is shown (`appearance` = always) or whose submit button is locked;
  - otherwise on the first `focusin`, `input` or `pointerdown` in the form, or at submit. Forms listed in the `lazy_form_ids` argument of the input block (default: `newsletter`) always wait for interaction.
  - Containers added later (Magewire, AJAX cart) are picked up by a `MutationObserver`; removed containers get `turnstile.remove()` and their pending request is dropped.
- Without a usable token the fragment holds the submit and waits for one. With `appearance` = execute it calls `turnstile.execute()`. Once the token arrives, the form is submitted again with `requestSubmit()`, which re-runs browser validation, unless the form was closed or removed in the meantime.
- Every wait has a deadline: 20 s for api.js, 120 s for a token. Widget errors, `unsupported-callback`, expiry and challenge timeouts end the wait with a message. An error delivered to a waiting submit is cleared for immediate retry; errors before submit are reported on the next attempt. Unsupported-browser errors persist.
- A token is used once. Before handing it over the script checks its age and `turnstile.isExpired()`. After the submit it removes the temporary field and resets the widget.

Duplicate-submit protection covers token acquisition only. Two AJAX submissions of the same form can overlap, each with its own token. The server validates each submission and its replay store permits only one successful validation per token.

### Token field and Hyvä's Google loader

The token is posted as `g-recaptcha-response` (or the name Hyvä's `resultFieldNames` maps the type to), so Magento's server-side resolvers need no change. The widget is rendered with `response-field: false` and the module adds the hidden field only at submit, then removes it. A permanent `g-recaptcha-response` field would match the selector of Hyvä's Google loader (`Magento_ReCaptchaFrontendUi::js/script_loader.phtml`), which then loads Google's api.js for a Turnstile form.

The same loader enables every `button[data-recaptcha-btn]` once Google's api.js has loaded. The module renames that attribute to `data-mageos-turnstile-btn` on buttons of Turnstile forms and enables them only after the Turnstile widget has rendered. If Google's script has already enabled such a button before this module's script runs, the button is disabled again until the Turnstile widget renders.

## Non-API dependencies

Nothing in Hyvä carries an `@api` annotation. This module depends on:

| Dependency | Where | Reason |
|---|---|---|
| Block names `recaptcha_input_field_<type>`, `recaptcha_validation_<type>` and the `form_id` / `input_element_id` block data | `view/frontend/layout/hyva_default.xml`, templates | How `Hyva\Theme\ViewModel\ReCaptcha` dispatches a captcha type. |
| The validation fragment contract: `$form`, `this.errors`, `this.hasCaptchaToken`, `this.setErrorMessages`, `window.dispatchMessages` | `view/frontend/templates/validation.phtml` | Variables of the Hyvä form components the fragment runs in. |
| Hyvä forms submitting through a `submit` event handler and capturing token fields synchronously | `view/frontend/web/js/turnstile.js` | `requestSubmit()` resumes a held submit; temporary token fields are removed after the synchronous handler. |
| `Hyva\Theme\ViewModel\ReCaptcha::getResultTokenFieldName()`, `calcJsInstanceSuffix()` | `view/frontend/templates/input.phtml` | Token field name and container id, the same way Hyvä's Google templates use them. |
| `Hyva\Theme\Model\ViewModelRegistry` (`$viewModels`), `Hyva\Theme\ViewModel\HyvaCsp` | templates | Hyvä template variables. |
| Layout handle `hyva_default` | `view/frontend/layout/hyva_default.xml` | Added by Hyvä on Hyvä themes only, which keeps the blocks off Luma. |
| `data-recaptcha-btn` attribute and the selector of Hyvä's Google loader | `view/frontend/web/js/turnstile.js` | See "Token field and Hyvä's Google loader". |
| `MageOS\Turnstile\Model\CaptchaType::CODE` and the `rendering` keys of the Turnstile UI config | `ViewModel/WidgetConfig.php` | Companion package of the same project. |

The PHP class itself uses `@api` types only: `Magento\ReCaptchaUi\Model\UiConfigResolverInterface`, `Magento\Framework\View\Element\Block\ArgumentInterface`, `Magento\Framework\Serialize\Serializer\Json`.

## Not covered

- Stock Hyvä templates finish with `$form.submit()`, so the submit button's name/value is omitted from the POST with or without Turnstile, even though the resumed submit event preserves its submitter.
- Hyvä Checkout (closed source; its reCAPTCHA integration is Google-only).
- Custom forms that hard-code Google block aliases instead of calling the Hyvä view model.
- Forms rendered by Magewire after page load are rendered lazily on interaction, but are untested.

CI installs the package into currently supported Mage-OS versions and checks DI compilation, PHPUnit, the Magento2 coding standard and Composer advisories. Until the core dependency `mage-os/module-turnstile: ^1.0` is released, CI installs its `main` branch as 1.0.0. The package declares no Composer repositories. Configure Hyvä git repositories in the consuming project; CI declares them in `.github/workflows/ci.yml`. CI gets the Mage-OS repository through Graycore’s `magento_repository` input. The PHPUnit suite in `Test/Unit` covers the script loader's configuration check; CI runs `Test/Unit`.

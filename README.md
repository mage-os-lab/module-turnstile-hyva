# MageOS Turnstile for Hyvä

Hyvä storefront support for the `mageos_turnstile` captcha type of [`mage-os/module-turnstile`](../module-turnstile). Every Hyvä form that already supports reCAPTCHA through `Hyva\Theme\ViewModel\ReCaptcha` renders Cloudflare Turnstile when its type in **Stores > Configuration > Security > Google reCAPTCHA Storefront** is set to Turnstile. Google types keep working on the same page.

Verified with Mage-OS 4.1.0, `hyva-themes/magento2-theme-module` 1.5.5 and `hyva-themes/magento2-default-theme` 1.5.5. Hyvä Checkout is not supported.

## Install

```bash
composer require mage-os/module-turnstile-hyva
bin/magento module:enable MageOS_TurnstileHyva
bin/magento setup:upgrade
```

No Tailwind build step is needed; the module ships no CSS.

## How it works

- `view/frontend/layout/hyva_default.xml` declares the blocks Hyvä looks up by type: `recaptcha_input_field_mageos_turnstile` (widget container) and `recaptcha_validation_mageos_turnstile` (the JavaScript fragment Hyvä inserts into the form's `submitForm()`), plus one loader block in `before.body.end`.
- The container carries its options as a `data-mageos-turnstile` JSON attribute. There is no inline script, so the templates need no CSP nonce or hash and work on the default and the CSP theme alike.
- `view/frontend/web/js/turnstile.js` is the only script. It loads `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` once and renders widgets with `turnstile.render()`:
  - on page load for a visible form whose widget is shown (`appearance` = always) or whose submit button is locked;
  - otherwise on the first `focusin`, `input` or `pointerdown` in the form, or at submit. Forms listed in the `lazy_form_ids` argument of the input block (default: `newsletter`) always wait for interaction.
- With `appearance` = execute the widget runs `turnstile.execute()` at submit; the fragment holds the submit and calls `submitForm()` again once the token arrives.
- Expired and timed-out widgets are reset. A token is used once: after it is read the widget is reset, so a failed AJAX submit (authentication popup) gets a fresh token.

### Token field and Hyvä's Google loader

The token is posted as `g-recaptcha-response` (or the name Hyvä's `resultFieldNames` maps the type to), so Magento's server-side resolvers need no change. The widget is rendered with `response-field: false` and the module adds the hidden field only at submit, then removes it. A permanent `g-recaptcha-response` field would match the selector of Hyvä's Google loader (`Magento_ReCaptchaFrontendUi::js/script_loader.phtml`), which then loads Google's api.js for a Turnstile form.

The same loader enables every `button[data-recaptcha-btn]` once Google's api.js has loaded. The module renames that attribute to `data-mageos-turnstile-btn` on buttons of Turnstile forms and enables them only after the Turnstile widget has rendered.

## Non-API dependencies

Nothing in Hyvä carries an `@api` annotation. This module depends on:

| Dependency | Where | Reason |
|---|---|---|
| Block names `recaptcha_input_field_<type>`, `recaptcha_validation_<type>` and the `form_id` / `input_element_id` block data | `view/frontend/layout/hyva_default.xml`, templates | How `Hyva\Theme\ViewModel\ReCaptcha` dispatches a captcha type. |
| The validation fragment contract: `$form`, `this.errors`, `this.hasCaptchaToken`, `this.submitForm`, `this.setErrorMessages`, `window.dispatchMessages` | `view/frontend/templates/validation.phtml` | Variables of the Hyvä form components the fragment runs in. |
| `Hyva\Theme\ViewModel\ReCaptcha::getResultTokenFieldName()`, `calcJsInstanceSuffix()` | `view/frontend/templates/input.phtml` | Token field name and container id, the same way Hyvä's Google templates use them. |
| `Hyva\Theme\Model\ViewModelRegistry` (`$viewModels`), `Hyva\Theme\ViewModel\HyvaCsp` | templates | Hyvä template variables. |
| Layout handle `hyva_default` | `view/frontend/layout/hyva_default.xml` | Added by Hyvä on Hyvä themes only, which keeps the blocks off Luma. |
| `data-recaptcha-btn` attribute and the selector of Hyvä's Google loader | `view/frontend/web/js/turnstile.js` | See "Token field and Hyvä's Google loader". |
| `MageOS\Turnstile\Model\CaptchaType::CODE` and the `rendering` keys of the Turnstile UI config | `ViewModel/WidgetConfig.php` | Companion package of the same project. |

The PHP class itself uses `@api` types only: `Magento\ReCaptchaUi\Model\UiConfigResolverInterface`, `Magento\Framework\View\Element\Block\ArgumentInterface`, `Magento\Framework\Serialize\Serializer\Json`.

## Not covered

- Hyvä Checkout (closed source; its reCAPTCHA integration is Google-only).
- Custom forms that hard-code Google block aliases instead of calling the Hyvä view model.
- Forms rendered by Magewire after page load are rendered lazily on interaction, but are untested.

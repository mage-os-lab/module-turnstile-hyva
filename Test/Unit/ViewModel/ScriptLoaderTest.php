<?php

declare(strict_types=1);

namespace MageOS\TurnstileHyva\Test\Unit\ViewModel;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Store\Model\ScopeInterface;
use MageOS\Turnstile\Model\CaptchaType;
use MageOS\TurnstileHyva\ViewModel\ScriptLoader;
use PHPUnit\Framework\TestCase;

class ScriptLoaderTest extends TestCase
{
    public function testLoadsWhenCustomFormUsesTurnstileAmongOtherTypes(): void
    {
        $this->assertLoadingDecision([
            'customer_login' => 'recaptcha_v3',
            'custom_form' => CaptchaType::CODE,
            'newsletter' => '',
        ], true);
    }

    public function testDoesNotLoadForGoogleOnlyTypes(): void
    {
        $this->assertLoadingDecision([
            'customer_login' => 'recaptcha_v3',
            'contact' => 'recaptcha',
            'newsletter' => 'invisible',
        ], false);
    }

    public function testDoesNotLoadWhenAllTypesAreEmpty(): void
    {
        $this->assertLoadingDecision(['customer_login' => '', 'newsletter' => ''], false);
    }

    public function testDoesNotLoadForNullGroup(): void
    {
        $this->assertLoadingDecision(null, false);
    }

    public function testDoesNotLoadForNonArrayGroup(): void
    {
        $this->assertLoadingDecision(CaptchaType::CODE, false);
    }

    public function testDoesNotMatchNonStringTypes(): void
    {
        $this->assertLoadingDecision(['custom_form' => true], false);
    }

    private function assertLoadingDecision(mixed $types, bool $expected): void
    {
        $scopeConfig = $this->createMock(ScopeConfigInterface::class);
        $scopeConfig->expects($this->once())
            ->method('getValue')
            ->with('recaptcha_frontend/type_for', ScopeInterface::SCOPE_WEBSITE)
            ->willReturn($types);

        $this->assertSame($expected, (new ScriptLoader($scopeConfig))->shouldLoad());
    }
}

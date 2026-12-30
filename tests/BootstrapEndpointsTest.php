<?php

declare(strict_types=1);

namespace Seba1rx\TabManager\Tests;

use PHPUnit\Framework\TestCase;

/**
 * bin/bootstrap.php answers /tabmanager/* when the autoloader loads, unless the app switches the
 * endpoints off. Each case runs in its own PHP process: the bootstrap calls exit and defines
 * constants.
 */
final class BootstrapEndpointsTest extends TestCase
{
    /**
     * Loads the Composer autoloader (which runs the bootstrap, as in an app's front controller)
     * for GET /tabmanager/tab-status in a child process.
     *
     * @param string $before PHP code run before requiring the autoloader.
     * @param array<string, string> $env Extra environment variables for the child process.
     * @return string Output of the child: the endpoint's JSON, or "app" when the request reached the app.
     */
    private function request(string $before = '', array $env = []): string
    {
        $autoload = var_export(dirname(__DIR__) . '/vendor/autoload.php', true);
        $code = '$_SERVER["REQUEST_URI"] = "/tabmanager/tab-status"; $_SERVER["REQUEST_METHOD"] = "GET"; '
            . $before . ' require ' . $autoload . '; echo "app";';
        $command = [PHP_BINARY, '-r', $code];
        $process = proc_open($command, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, $env + getenv());
        $this->assertIsResource($process);
        $out = (string) stream_get_contents($pipes[1]);
        stream_get_contents($pipes[2]);
        proc_close($process);
        return $out;
    }

    public function testByDefaultTheBootstrapAnswersTheEndpoint(): void
    {
        $out = $this->request();

        $this->assertStringContainsString('"indexed"', $out);
        $this->assertStringNotContainsString('app', $out);
    }

    public function testAConstantDefinedBeforeTheAutoloaderSwitchesTheEndpointsOff(): void
    {
        $this->assertSame('app', $this->request('define("TABMANAGER_ENDPOINTS", false);'));
    }

    public function testTheEnvironmentVariableSwitchesTheEndpointsOff(): void
    {
        foreach (['off', '0', 'false', ' OFF '] as $value) {
            $this->assertSame('app', $this->request('', ['TABMANAGER_ENDPOINTS' => $value]), $value);
        }
    }

    public function testOtherValuesKeepTheEndpointsOn(): void
    {
        $this->assertStringContainsString('"indexed"', $this->request('', ['TABMANAGER_ENDPOINTS' => 'on']));
        $this->assertStringContainsString('"indexed"', $this->request('define("TABMANAGER_ENDPOINTS", true);'));
    }
}

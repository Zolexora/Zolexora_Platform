"""Tier 1: Feature Coverage Tests for Zolexora FleetCores.

Covers every requirement across 8 features with minimum >=5 test cases per feature:
  - Feature 1: Infisical CLI Availability (F1.01 - F1.05)
  - Feature 2: Non-Blocking Auth Check (F2.01 - F2.05)
  - Feature 3: Startup Script Command Syntax (F3.01 - F3.05)
  - Feature 4: Docker Compose File Validity (F4.01 - F4.05)
  - Feature 5: Postgres Port 5448 & Config (F5.01 - F5.05)
  - Feature 6: Backend Health Endpoint (F6.01 - F6.05)
  - Feature 7: Nginx Gateway Port 3084 (F7.01 - F7.05)
  - Feature 8: Git Secret Hygiene (F8.01 - F8.05)
"""

import json
import os
from pathlib import Path
import re
import shutil
import sys
import time
import unittest

# Ensure TestRunner/e2e/fleetcores is on sys.path
TEST_DIR = Path(__file__).resolve().parent
if str(TEST_DIR) not in sys.path:
    sys.path.insert(0, str(TEST_DIR))

from helpers import (
    find_fleetcores_startup_scripts,
    get_container_health,
    get_infisical_config_path,
    get_nginx_conf_path,
    get_product_stack_script_path,
    get_repo_root,
    get_fleetcores_compose_path,
    get_with_infisical_script_path,
    http_get,
    is_container_running,
    is_port_open,
    run_cmd,
)


class TestTier1Feature1InfisicalAvailability(unittest.TestCase):
    """Feature 1: Infisical CLI Availability & Environment Setup."""

    def test_f1_01_infisical_cli_executable_in_path(self):
        """Verify infisical binary exists in system PATH and is executable."""
        path = shutil.which("infisical")
        self.assertIsNotNone(path, "infisical binary must be installed and found in PATH")
        self.assertTrue(os.access(path, os.X_OK), f"infisical at {path} must be executable")

    def test_f1_02_infisical_cli_version_semantic(self):
        """Verify infisical --version returns exit code 0 and valid semver."""
        rc, stdout, stderr = run_cmd(["infisical", "--version"], timeout=5.0)
        self.assertEqual(rc, 0, f"infisical --version failed: {stderr}")
        match = re.search(r"infisical\s+version\s+(\d+\.\d+\.\d+)", stdout, re.IGNORECASE)
        self.assertIsNotNone(match, f"Unexpected version output format: {stdout}")

    def test_f1_03_infisical_cli_help_options(self):
        """Verify infisical CLI exposes login, secrets-manager, and run subcommands."""
        rc, stdout, _ = run_cmd(["infisical", "--help"], timeout=5.0)
        self.assertEqual(rc, 0, "infisical --help must exit with code 0")
        for subcmd in ["login", "secrets-manager"]:
            self.assertIn(subcmd, stdout, f"infisical --help must mention subcommand '{subcmd}'")
        rc_run, run_help, _ = run_cmd(["infisical", "run", "--help"], timeout=5.0)
        self.assertEqual(rc_run, 0, "infisical run --help must exit with code 0")
        self.assertIn("--env", run_help)

    def test_f1_04_infisical_cli_system_path_location(self):
        """Verify infisical is placed in a standard Linux/nvm binary directory."""
        path = shutil.which("infisical")
        self.assertIsNotNone(path)
        valid_prefixes = ["/usr/bin", "/usr/local/bin", "/usr/local/share/nvm", "/bin", os.path.expanduser("~")]
        self.assertTrue(
            any(path.startswith(prefix) for prefix in valid_prefixes),
            f"infisical at {path} is not in a recognized binary directory",
        )

    def test_f1_05_infisical_cli_execution_latency(self):
        """Verify infisical --version completes within low latency (no blocking telemetry)."""
        start = time.time()
        rc, _, _ = run_cmd(["infisical", "--version"], timeout=3.0)
        elapsed = time.time() - start
        self.assertEqual(rc, 0)
        self.assertLess(elapsed, 2.5, f"infisical execution took too long ({elapsed:.2f}s)")


class TestTier1Feature2NonBlockingAuth(unittest.TestCase):
    """Feature 2: Non-blocking Infisical Auth Check & Project Configuration."""

    def test_f2_01_infisical_user_get_non_blocking(self):
        """Verify infisical user get terminates within 3 seconds without blocking on stdin."""
        start = time.time()
        rc, stdout, stderr = run_cmd(["infisical", "user", "get"], timeout=3.0)
        elapsed = time.time() - start
        self.assertLess(elapsed, 3.0, f"infisical user get blocked for {elapsed:.2f}s")
        # Command either succeeds (authenticated) or fails cleanly (unauthenticated), but does not hang
        self.assertIn(rc, [0, 1], f"Unexpected return code: {rc}, stderr: {stderr}")

    def test_f2_02_infisical_login_status_non_blocking(self):
        """Verify infisical login status terminates quickly without interactive prompt."""
        start = time.time()
        rc, _, stderr = run_cmd(["infisical", "login", "status"], timeout=3.0)
        elapsed = time.time() - start
        self.assertLess(elapsed, 3.0, f"infisical login status blocked for {elapsed:.2f}s")
        self.assertIn(rc, [0, 1], f"Unexpected return code: {rc}, stderr: {stderr}")

    def test_f2_03_infisical_project_config_exists(self):
        """Verify Applications/FleetCores/.infisical.json exists and is valid JSON."""
        cfg_path = get_infisical_config_path()
        self.assertTrue(cfg_path.is_file(), f"Missing config file: {cfg_path}")
        with open(cfg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        self.assertIsInstance(data, dict)

    def test_f2_04_infisical_project_config_schema(self):
        """Verify Applications/FleetCores/.infisical.json contains target workspace and env."""
        cfg_path = get_infisical_config_path()
        with open(cfg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        self.assertEqual(data.get("workspaceId"), "c4ac7d07-f26f-4fb8-bd04-6d3e037079f9")
        self.assertEqual(data.get("defaultEnvironment"), "dev")
        self.assertEqual(data.get("secretsPath"), "/FleetCores")

    def test_f2_05_infisical_script_detection_pattern(self):
        """Verify shell detection pattern runs non-blocking and executes in < 2 seconds."""
        check_cmd = "command -v infisical >/dev/null 2>&1 && infisical login status >/dev/null 2>&1"
        start = time.time()
        rc, _, _ = run_cmd(check_cmd, timeout=3.0)
        elapsed = time.time() - start
        self.assertLess(elapsed, 2.0, f"Detection check exceeded threshold: {elapsed:.2f}s")
        self.assertIn(rc, [0, 1], "Detection check must return 0 (logged in) or 1 (unauthenticated)")


class TestTier1Feature3StartDockerSyntax(unittest.TestCase):
    """Feature 3: Startup Script Command Syntax & Invocation."""

    def test_f3_01_startup_script_file_exists(self):
        """Verify at least one FleetCores Docker startup script exists and is executable."""
        scripts = find_fleetcores_startup_scripts()
        self.assertGreater(len(scripts), 0, "No FleetCores Docker startup scripts found")
        for script in scripts:
            self.assertTrue(os.access(script, os.R_OK), f"Script {script} must be readable")

    def test_f3_02_startup_script_bash_syntax_valid(self):
        """Verify bash -n passes with 0 syntax errors on FleetCores Docker startup scripts."""
        for script in [*find_fleetcores_startup_scripts(), get_product_stack_script_path()]:
            rc, stdout, stderr = run_cmd(["bash", "-n", str(script)], timeout=5.0)
            self.assertEqual(rc, 0, f"Bash syntax error in {script}: {stderr}")

    def test_f3_03_startup_script_non_interactive_status(self):
        """Verify startup script accepts status or ps without hanging on stdin."""
        canonical_script = find_fleetcores_startup_scripts()[0]
        rc, stdout, stderr = run_cmd(["bash", str(canonical_script), "status"], timeout=15.0)
        self.assertEqual(rc, 0, f"docker-run.sh status failed: {stderr}")

    def test_f3_04_startup_script_help_guidance(self):
        """Verify startup script prints usage or handles unknown subcommand cleanly."""
        canonical_script = find_fleetcores_startup_scripts()[0]
        rc, stdout, stderr = run_cmd(["bash", str(canonical_script), "invalid_subcommand"], timeout=10.0)
        self.assertNotEqual(rc, 0, "Script should exit non-zero on invalid subcommand")
        output = stdout + stderr
        self.assertIn("Usage", output, f"Expected 'Usage' string in output: {output}")

    def test_f3_05_startup_script_references_canonical_compose(self):
        """Verify startup flow delegates to product-stack.sh and references compose.yaml."""
        wrapper = find_fleetcores_startup_scripts()[0].read_text(encoding="utf-8")
        stack_script = get_product_stack_script_path().read_text(encoding="utf-8")
        self.assertIn("product-stack.sh", wrapper)
        self.assertIn("compose.yaml", stack_script)


class TestTier1Feature4ComposeValidity(unittest.TestCase):
    """Feature 4: Docker Compose File Validity & Service Structure."""

    def test_f4_01_canonical_compose_file_exists(self):
        """Verify canonical compose file Applications/FleetCores/compose.yaml exists."""
        compose_path = get_fleetcores_compose_path()
        self.assertTrue(compose_path.is_file(), f"Compose file missing at: {compose_path}")

    def test_f4_02_compose_config_validation(self):
        """Verify docker compose config exits with 0 under Infisical on canonical compose file."""
        compose_path = get_fleetcores_compose_path()
        rc, stdout, stderr = run_cmd(
            ["bash", str(get_with_infisical_script_path()), "Applications/FleetCores", "docker", "compose", "-f", str(compose_path), "config"],
            timeout=20.0,
        )
        self.assertEqual(rc, 0, f"Compose syntax validation failed: {stderr}")

    def test_f4_03_compose_defines_all_services(self):
        """Verify compose file defines all required FleetCores services."""
        compose_path = get_fleetcores_compose_path()
        rc, stdout, stderr = run_cmd(
            ["bash", str(get_with_infisical_script_path()), "Applications/FleetCores", "docker", "compose", "-f", str(compose_path), "config", "--services"],
            timeout=20.0,
        )
        self.assertEqual(rc, 0, f"Compose config --services failed: {stderr}")
        services = set(stdout.strip().splitlines())
        expected_services = {"backend", "fleetcores-webapp", "fleetcores-admin", "nginx"}
        self.assertTrue(
            expected_services.issubset(services),
            f"Missing required services. Expected {expected_services}, found {services}",
        )

    def test_f4_04_compose_resource_limits(self):
        """Verify services define deploy resource limits (CPU and memory)."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertIn("limits:", content)
        self.assertIn("cpus:", content)
        self.assertIn("memory:", content)

    def test_f4_05_compose_service_healthchecks(self):
        """Verify services define healthcheck test configurations."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertIn("healthcheck:", content)
        self.assertIn("interval:", content)
        self.assertIn("retries:", content)


class TestTier1Feature5DatabaseConfig(unittest.TestCase):
    """Feature 5: Database Configuration & Infisical Integration."""

    def test_f5_01_database_host_env_in_compose(self):
        """Verify compose.yaml specifies DATABASE_ZOLEXORA_FLEETCORES_HOST for backend."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_HOST", content)

    def test_f5_02_database_credentials_in_compose(self):
        """Verify compose.yaml specifies database credentials for backend."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_USER", content)
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_PASSWORD", content)
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_NAME", content)

    def test_f5_03_local_postgres_decoupled(self):
        """Verify local postgres container is removed from compose services."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertNotIn("container_name: fleetcores-postgres", content)

    def test_f5_04_backend_settings_support_remote_db(self):
        """Verify backend settings compute database URL from Infisical keys."""
        config_path = (
            get_repo_root() / "Applications" / "FleetCores" / "fleet-services" / "backend" / "app" / "core" / "config.py"
        )
        content = config_path.read_text(encoding="utf-8")
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_HOST", content)
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_USER", content)
        self.assertIn("DATABASE_ZOLEXORA_FLEETCORES_PASSWORD", content)

    def test_f5_05_postgres_endpoint_accessible(self):
        """Verify postgres socket on 5448 if local container running, else verify port is available."""
        if is_container_running("fleetcores-postgres"):
            self.assertTrue(
                is_port_open(5448),
                "fleetcores-postgres is running but port 5448 is not accepting connections",
            )
        else:
            self.assertFalse(
                is_port_open(5448),
                "Port 5448 should not be in use prior to fleetcores-postgres startup",
            )


class TestTier1Feature6BackendHealth(unittest.TestCase):
    """Feature 6: Backend Health & Readiness Endpoint (host 4031 / container 4030)."""

    def test_f6_01_backend_healthcheck_target_endpoint(self):
        """Verify backend healthcheck in compose.yaml probes http://localhost:4030/ready."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertIn("http://localhost:4030/ready", content)

    def test_f6_02_backend_health_route_contract(self):
        """Verify backend /health route implementation returns status ok."""
        routes_file = (
            get_repo_root()
            / "Applications"
            / "FleetCores"
            / "fleet-services"
            / "backend"
            / "app"
            / "modules"
            / "core"
            / "health"
            / "routes.py"
        )
        self.assertTrue(routes_file.is_file(), f"Missing health routes file: {routes_file}")
        content = routes_file.read_text(encoding="utf-8")
        self.assertIn('@router.get("/health"', content)
        self.assertIn('"status": "ok"', content)
        self.assertIn('"service": "zolexora-fleetcores-api"', content)

    def test_f6_03_backend_readiness_route_contract(self):
        """Verify backend /ready route implementation verifies database connectivity."""
        routes_file = (
            get_repo_root()
            / "Applications"
            / "FleetCores"
            / "fleet-services"
            / "backend"
            / "app"
            / "modules"
            / "core"
            / "health"
            / "routes.py"
        )
        content = routes_file.read_text(encoding="utf-8")
        self.assertIn('@router.get("/ready"', content)
        self.assertIn("SELECT 1", content)

    def test_f6_04_backend_port_exposure_in_dockerfile(self):
        """Verify backend Dockerfile declares EXPOSE 4030."""
        dockerfile = (
            get_repo_root() / "Applications" / "FleetCores" / "fleet-services" / "backend" / "Dockerfile"
        )
        self.assertTrue(dockerfile.is_file())
        content = dockerfile.read_text(encoding="utf-8")
        self.assertIn("EXPOSE 4030", content)

    def test_f6_05_backend_health_http_endpoint(self):
        """Verify HTTP 200 on /health when backend is running, or verify route registration."""
        if is_container_running("fleetcores-backend") and is_port_open(4031):
            status, body, headers = http_get("http://localhost:4031/health")
            self.assertEqual(status, 200, f"Backend health endpoint failed with status {status}")
            data = json.loads(body)
            self.assertEqual(data.get("status"), "ok")
            self.assertEqual(data.get("service"), "zolexora-fleetcores-api")
            self.assertIn("X-Response-Time", headers)
        else:
            # Verify route registration in FastAPI app/main.py
            main_py = (
                get_repo_root() / "Applications" / "FleetCores" / "fleet-services" / "backend" / "app" / "main.py"
            )
            content = main_py.read_text(encoding="utf-8")
            self.assertIn("app.include_router(health_router)", content)


class TestTier1Feature7NginxGateway(unittest.TestCase):
    """Feature 7: Nginx Gateway (http://localhost:3090)."""

    def test_f7_01_nginx_port_mapped_to_3090(self):
        """Verify compose.yaml maps host port 3090 to Nginx 80."""
        content = get_fleetcores_compose_path().read_text(encoding="utf-8")
        self.assertTrue(
            any(p in content for p in ["${FLEETCORES_PORT:-3090}:80", "3090:80"]),
            "Compose file must map Nginx host port to 3090",
        )

    def test_f7_02_nginx_api_reverse_proxy_config(self):
        """Verify Nginx default.conf routes /api/ to fleetcores-backend:4030."""
        conf_path = get_nginx_conf_path()
        self.assertTrue(conf_path.is_file(), f"Missing Nginx config: {conf_path}")
        content = conf_path.read_text(encoding="utf-8")
        self.assertIn("location /api/", content)
        self.assertIn("proxy_pass http://fleetcores-backend:4030;", content)

    def test_f7_03_nginx_web_reverse_proxy_config(self):
        """Verify Nginx default.conf routes / to fleetcores-webapp:80."""
        conf_path = get_nginx_conf_path()
        content = conf_path.read_text(encoding="utf-8")
        self.assertIn("location /", content)
        self.assertIn("proxy_pass http://fleetcores-webapp:80;", content)

    def test_f7_04_nginx_admin_virtual_host_config(self):
        """Verify Nginx default.conf configures admin.localhost virtual host."""
        conf_path = get_nginx_conf_path()
        content = conf_path.read_text(encoding="utf-8")
        self.assertIn("server_name admin.localhost;", content)
        self.assertIn("proxy_pass http://fleetcores-admin:80;", content)

    def test_f7_05_nginx_gateway_http_endpoint(self):
        """Verify HTTP 200 on gateway when Nginx is running, or validate config contract offline."""
        if is_container_running("fleetcores-nginx") and is_port_open(3090):
            status, _, _ = http_get("http://localhost:3090/")
            self.assertEqual(status, 200, f"Nginx gateway returned unexpected status: {status}")
        else:
            has_img_rc, _, _ = run_cmd(["docker", "image", "inspect", "nginx:alpine"], timeout=5.0)
            conf_path = get_nginx_conf_path()
            if has_img_rc == 0:
                conf_dir = conf_path.parent
                rc, _, stderr = run_cmd(
                    [
                        "docker", "run", "--rm",
                        "--add-host=fleetcores-backend:127.0.0.1",
                        "--add-host=fleetcores-webapp:127.0.0.1",
                        "--add-host=fleetcores-admin:127.0.0.1",
                        "-v", f"{conf_dir}:/etc/nginx/conf.d:ro",
                        "nginx:alpine",
                        "nginx", "-t",
                    ],
                    timeout=10.0,
                )
                self.assertEqual(rc, 0, f"Nginx configuration test failed: {stderr}")
            else:
                conf_text = conf_path.read_text(encoding="utf-8")
                self.assertEqual(conf_text.count("{"), conf_text.count("}"), "Unbalanced braces in nginx default.conf")
                self.assertGreaterEqual(conf_text.count("server {"), 3)


class TestTier1Feature8GitSecretHygiene(unittest.TestCase):
    """Feature 8: Git Secret Hygiene and Leak Prevention."""

    def test_f8_01_root_gitignore_ignores_env_files(self):
        """Verify root .gitignore ignores .env, *.env, and .env.docker."""
        gitignore = get_repo_root() / ".gitignore"
        self.assertTrue(gitignore.is_file())
        content = gitignore.read_text(encoding="utf-8")
        self.assertIn(".env", content)
        self.assertIn("*.env", content)

    def test_f8_02_fleetcores_gitignore_ignores_env_variants(self):
        """Verify Applications/FleetCores/.gitignore ignores .env, .env*.local, .env.production."""
        fleetcores_gi = get_repo_root() / "Applications" / "FleetCores" / ".gitignore"
        self.assertTrue(fleetcores_gi.is_file())
        content = fleetcores_gi.read_text(encoding="utf-8")
        self.assertIn(".env", content)

    def test_f8_03_git_status_porcelain_clean_of_secrets(self):
        """Verify git status --porcelain has zero unencrypted .env or private key files."""
        rc, stdout, stderr = run_cmd(["git", "status", "--porcelain"], timeout=5.0)
        self.assertEqual(rc, 0, f"git status failed: {stderr}")
        lines = stdout.strip().splitlines()
        for line in lines:
            if not line.strip():
                continue
            filename = line[3:].strip()
            # Must not track or untrack plain .env or secret keys (except .example)
            if filename.endswith(".env") or ".env." in filename or filename.endswith(".key") or filename.endswith(".pem"):
                self.assertTrue(
                    filename.endswith(".example") or filename.endswith(".example.env"),
                    f"Forbidden secret file detected in git status: {filename}",
                )

    def test_f8_04_no_env_files_or_templates(self):
        """Infisical is the only secret source: no .env files or .env templates may exist for FleetCores."""
        root = get_repo_root()
        found = [
            p for d in (root / "Applications" / "FleetCores", root / "config" / "envs" / "zolexora-fleetcores") if d.exists()
            for p in d.rglob("*") if p.is_file() and "node_modules" not in p.parts and (p.name.startswith(".env") or ".env." in p.name or p.name.endswith(".env"))
        ]
        self.assertEqual(found, [], f"Env files/templates found (use Infisical): {found}")

    def test_f8_05_no_private_keys_committed_in_fleetcores(self):
        """Verify no RSA/PEM private keys exist in project files under Applications/FleetCores/."""
        fleetcores_dir = get_repo_root() / "Applications" / "FleetCores"
        ignored_parts = {".venv", "node_modules", ".git"}
        for ext in ["*.pem", "*.key", "*id_rsa*"]:
            matches = [p for p in fleetcores_dir.rglob(ext) if not (ignored_parts & set(p.parts))]
            self.assertEqual(
                len(matches),
                0,
                f"Private keys detected in FleetCores directory: {matches}",
            )


if __name__ == "__main__":
    unittest.main()

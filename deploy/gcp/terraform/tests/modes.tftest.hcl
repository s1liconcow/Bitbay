mock_provider "google" {}
override_data {
  target = data.google_project.current
  values = { number = "123456789012" }
}
variables {
  project_id    = "bitbay-fixture"
  r2_account_id = "00000000000000000000000000000000"
  trace_bucket  = "fixture-traces"
  images = {
    proxy   = "us-central1-docker.pkg.dev/bitbay-fixture/bitbay/proxy@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    gateway = "us-central1-docker.pkg.dev/bitbay-fixture/bitbay/gateway@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  }
}
run "pilot" {
  command = plan
  assert {
    condition     = keys(google_cloud_run_v2_service.service) == ["gateway"] && length(google_cloud_tasks_queue.work) == 0 && length(google_storage_bucket.fleet) == 0
    error_message = "Pilot must run without app, celld or queue resources."
  }
  assert {
    condition     = length(google_compute_instance.journal.network_interface[0].access_config) == 0 && length(google_compute_instance.journal.attached_disk) == 1
    error_message = "The journal must have a separate persistent disk and a private network interface."
  }
  assert {
    condition     = !strcontains(local.guest, "bitbay@live.service") && lookup(yamldecode(local.guest).write_files[0], "encoding", "") == "b64"
    error_message = "Boot configuration must be valid YAML and exclude celld."
  }
}
run "full" {
  command = plan
  variables {
    mode       = "full"
    objgit     = { origin = "https://git.example.com", workspace = "original" }
    git_bucket = "fixture-git"
    mail_from  = "qa@example.test"
    images = {
      proxy   = "us-central1-docker.pkg.dev/bitbay-fixture/bitbay/proxy@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      gateway = "us-central1-docker.pkg.dev/bitbay-fixture/bitbay/gateway@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      app     = "us-central1-docker.pkg.dev/bitbay-fixture/bitbay/app@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
    }
  }
  assert {
    condition     = local.app_env.OBJGIT_URL == "https://git.example.com" && local.app_env.OBJGIT_WORKSPACE == "original" && local.grants["web/OBJGIT_TOKEN"].id == "objgit-token" && local.grants["work/OBJGIT_TOKEN"].id == "objgit-token" && !contains(keys(local.grants), "gateway/OBJGIT_TOKEN")
    error_message = "Only web and task workers need access to the ObjGit service."
  }
  assert {
    condition     = keys(google_cloud_run_v2_service.service) == ["gateway", "web", "work"] && keys(google_cloud_run_v2_service_iam_member.public) == ["gateway", "web"] && length(google_cloud_run_v2_service_iam_member.dispatch) == 1
    error_message = "Only the app and trace gateway are public; the task consumer requires IAM."
  }
  assert {
    condition     = length(google_cloud_tasks_queue.work) == 1 && length(google_storage_bucket.fleet) == 1 && strcontains(local.guest, "bitbay@live.service") && local.origin == "https://bitbay-web-123456789012.us-central1.run.app"
    error_message = "Full mode must start the room worker, provision a task queue and use a canonical app origin."
  }
}
run "incomplete_full" {
  command = plan
  variables { mode = "full" }
  expect_failures = [terraform_data.configuration]
}

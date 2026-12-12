locals {
  app_secrets = merge({ R2_ACCESS_KEY = "git-access-key", R2_SECRET_KEY = "git-secret-key", AUTH_SECRET = "auth-secret", MAIL_KEY = "mail-key", TRACE_TOKEN = "trace-bearer" },
    var.objgit == null ? {} : { OBJGIT_TOKEN = "objgit-token" }
  )
  service_secrets = { for s in local.services : s => s == "gateway" ? tomap({ TRACE_TOKEN = "trace-bearer" }) : local.app_secrets }
  grants = merge([for service, values in local.service_secrets : {
    for key, id in values : "${service}/${key}" => { service = service, id = id }
  }]...)
  append_url = "http://${google_compute_address.vm.address}:8080"
  app_env = merge({
    PROJECT_ID    = var.project_id, REGION = var.region, R2_ENDPOINT = "https://${var.r2_account_id}.r2.cloudflarestorage.com",
    R2_BUCKET     = coalesce(var.git_bucket, "unused"), ORIGIN = local.origin, SENDER = coalesce(var.mail_from, "unused"),
    TASK_QUEUE    = "${var.name}-work", TASK_URL = local.worker_url,
    TASK_IDENTITY = "${var.name}-dispatch@${var.project_id}.iam.gserviceaccount.com",
    VERTEX_MODEL  = var.vertex_model, VERTEX_LOCATION = var.vertex_location,
    LIVE_URL      = "http://${google_compute_address.vm.address}:8090", TRACE_URL = local.append_url
    }, var.objgit == null ? {} : {
    OBJGIT_URL       = var.objgit.origin
    OBJGIT_WORKSPACE = var.objgit.workspace
  })
}
resource "google_secret_manager_secret_iam_member" "run" {
  for_each  = local.grants
  secret_id = "${var.name}-${each.value.id}"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.run[each.value.service].email}"
}
resource "google_cloud_tasks_queue" "work" {
  count    = local.full ? 1 : 0
  name     = "${var.name}-work"
  location = var.region
  rate_limits {
    max_concurrent_dispatches = 6
    max_dispatches_per_second = 10
  }
  retry_config {
    max_attempts  = 20
    min_backoff   = "5s"
    max_backoff   = "180s"
    max_doublings = 5
  }
}
resource "google_service_account" "dispatch" {
  count      = local.full ? 1 : 0
  account_id = "${var.name}-dispatch"
}
resource "google_cloud_tasks_queue_iam_member" "enqueue" {
  for_each = local.full ? toset(["web", "work"]) : toset([])
  name     = google_cloud_tasks_queue.work[0].name
  location = var.region
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${google_service_account.run[each.key].email}"
}
resource "google_service_account_iam_member" "act_as" {
  for_each           = local.full ? toset(["web", "work"]) : toset([])
  service_account_id = google_service_account.dispatch[0].name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.run[each.key].email}"
}
resource "google_project_iam_member" "vertex" {
  count   = local.full ? 1 : 0
  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = "serviceAccount:${google_service_account.run["work"].email}"
}
resource "google_cloud_run_v2_service" "service" {
  for_each            = local.services
  name                = "${var.name}-${each.key}"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false
  template {
    service_account                  = google_service_account.run[each.key].email
    timeout                          = each.key == "web" ? "3600s" : (each.key == "work" ? "600s" : "60s")
    max_instance_request_concurrency = each.key == "work" ? 1 : 40
    scaling { max_instance_count = each.key == "work" ? 6 : 8 }
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.net.name
        subnetwork = google_compute_subnetwork.run.name
      }
    }
    containers {
      image = each.key == "gateway" ? var.images.gateway : var.images.app
      ports { container_port = 8080 }
      resources { limits = { cpu = "1", memory = each.key == "work" ? "2Gi" : "512Mi" } }
      dynamic "env" {
        for_each = each.key == "gateway" ? tomap({ APPEND_UPSTREAM = local.append_url }) : merge(local.app_env, { PROCESS_ROLE = each.key })
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = local.service_secrets[each.key]
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = "${var.name}-${env.value}"
              version = var.secret_version
            }
          }
        }
      }
      startup_probe {
        http_get { path = "/healthz" }
        period_seconds    = 5
        failure_threshold = 24
      }
    }
  }
  depends_on = [google_compute_instance.journal, google_secret_manager_secret_iam_member.run, google_cloud_tasks_queue_iam_member.enqueue, google_service_account_iam_member.act_as]
}
resource "google_cloud_run_v2_service_iam_member" "public" {
  for_each = local.full ? toset(["web", "gateway"]) : toset(["gateway"])
  name     = google_cloud_run_v2_service.service[each.key].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
resource "google_cloud_run_v2_service_iam_member" "dispatch" {
  count    = local.full ? 1 : 0
  name     = google_cloud_run_v2_service.service["work"].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.dispatch[0].email}"
}
output "trace_url" {
  description = "HTTPS gateway for the Cloudflare pilot. The app bearer is required for every data operation."
  value       = google_cloud_run_v2_service.service["gateway"].uri
}
output "app_url" { value = local.full ? local.origin : null }
output "journal_disk" { value = google_compute_disk.journal.id }

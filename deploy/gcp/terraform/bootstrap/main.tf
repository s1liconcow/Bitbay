variable "project_id" { type = string }
variable "region" {
  type    = string
  default = "us-central1"
}
variable "name" {
  type    = string
  default = "bitbay"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,17}[a-z0-9]$", var.name))
    error_message = "Choose a lowercase resource prefix of 3–19 characters."
  }
}
variable "mode" {
  type    = string
  default = "pilot"
  validation {
    condition     = contains(["pilot", "full"], var.mode)
    error_message = "Select pilot or full."
  }
}
locals {
  full    = var.mode == "full"
  secrets = toset(concat(["trace-access-key", "trace-secret-key", "trace-bearer"], local.full ? ["git-access-key", "git-secret-key", "auth-secret", "mail-key", "objgit-token"] : []))
  apis    = toset(concat(["serviceusage.googleapis.com", "compute.googleapis.com", "run.googleapis.com", "iam.googleapis.com", "artifactregistry.googleapis.com", "secretmanager.googleapis.com"], local.full ? ["cloudtasks.googleapis.com", "aiplatform.googleapis.com", "storage.googleapis.com", "iamcredentials.googleapis.com"] : []))
}
resource "google_project_service" "api" {
  for_each           = local.apis
  service            = each.value
  disable_on_destroy = false
}
resource "google_artifact_registry_repository" "images" {
  location      = var.region
  repository_id = var.name
  format        = "DOCKER"
  depends_on    = [google_project_service.api]
}
resource "google_secret_manager_secret" "secret" {
  for_each  = local.secrets
  secret_id = "${var.name}-${each.value}"
  replication {
    auto {}
  }
  depends_on = [google_project_service.api]
}
output "registry" { value = "${var.region}-docker.pkg.dev/${var.project_id}/${var.name}" }
output "secret_ids" { value = { for k, v in google_secret_manager_secret.secret : k => v.secret_id } }

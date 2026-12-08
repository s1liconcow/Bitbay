data "google_project" "current" { project_id = var.project_id }
locals {
  full           = var.mode == "full"
  services       = toset(local.full ? ["gateway", "web", "work"] : ["gateway"])
  vm_secrets     = toset(["trace-access-key", "trace-secret-key", "trace-bearer"])
  prefix         = "${var.region}-docker.pkg.dev/${var.project_id}/${var.name}/"
  fleet_bucket   = "${var.project_id}-${var.name}-live"
  default_origin = "https://${var.name}-web-${data.google_project.current.number}.${var.region}.run.app"
  origin         = coalesce(var.public_origin, local.default_origin)
  worker_url     = "https://${var.name}-work-${data.google_project.current.number}.${var.region}.run.app"
  guest = templatefile("${path.module}/../cloud-init/cloud-init.yaml.tftpl", {
    full         = local.full
    disk_script  = filebase64("${path.module}/../cloud-init/disk.sh")
    guest_script = filebase64("${path.module}/../cloud-init/guest.py")
    guest_config = base64encode(jsonencode({
      project = var.project_id, name = var.name, account = var.r2_account_id, bucket = var.trace_bucket,
      prefix  = var.archive_prefix, secret_version = var.secret_version, fleet_bucket = local.full ? local.fleet_bucket : null,
      images  = { append = var.images.proxy, live = local.full ? var.images.app : null }
    }))
  })
}
resource "terraform_data" "configuration" {
  triggers_replace = sha256(local.guest)
  lifecycle {
    precondition {
      condition     = startswith(var.zone, "${var.region}-") && alltrue([for uri in compact([var.images.proxy, var.images.gateway, var.images.app]) : startswith(uri, local.prefix)])
      error_message = "Select a zone in the deployment region and images in the bootstrapped registry."
    }
    precondition {
      condition     = !local.full || (var.images.app != null && var.git_bucket != null && can(regex("^[^ @]+@[^ @]+$", var.mail_from)))
      error_message = "Full mode requires an app image, Git bucket and verified mail sender."
    }
  }
}
resource "google_compute_network" "net" {
  name                    = "${var.name}-net"
  auto_create_subnetworks = false
}
resource "google_compute_subnetwork" "run" {
  name                     = "${var.name}-services"
  network                  = google_compute_network.net.id
  ip_cidr_range            = "10.86.0.0/24"
  private_ip_google_access = true
}
resource "google_compute_subnetwork" "vm" {
  name                     = "${var.name}-storage"
  network                  = google_compute_network.net.id
  ip_cidr_range            = "10.86.1.0/28"
  private_ip_google_access = true
}
resource "google_compute_router" "router" {
  name    = "${var.name}-router"
  network = google_compute_network.net.id
}
resource "google_compute_router_nat" "nat" {
  name                               = "${var.name}-nat"
  router                             = google_compute_router.router.name
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "LIST_OF_SUBNETWORKS"
  subnetwork {
    name                    = google_compute_subnetwork.vm.id
    source_ip_ranges_to_nat = ["ALL_IP_RANGES"]
  }
}
resource "google_service_account" "vm" {
  account_id   = "${var.name}-journal"
  display_name = "Bitbay journal VM"
}
resource "google_service_account" "run" {
  for_each   = local.services
  account_id = "${var.name}-${each.key}"
}
resource "google_secret_manager_secret_iam_member" "vm" {
  for_each  = local.vm_secrets
  secret_id = "${var.name}-${each.value}"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.vm.email}"
}
resource "google_artifact_registry_repository_iam_member" "pull" {
  location   = var.region
  repository = var.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.vm.email}"
}
resource "google_storage_bucket" "fleet" {
  count                       = local.full ? 1 : 0
  name                        = local.fleet_bucket
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
}
resource "google_storage_bucket_iam_member" "fleet" {
  count  = local.full ? 1 : 0
  bucket = google_storage_bucket.fleet[0].name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.vm.email}"
}
resource "google_compute_address" "vm" {
  name         = "${var.name}-journal"
  address_type = "INTERNAL"
  subnetwork   = google_compute_subnetwork.vm.id
}
resource "google_compute_disk" "journal" {
  name = "${var.name}-journal"
  type = "pd-ssd"
  zone = var.zone
  size = var.journal_gb
  lifecycle { prevent_destroy = true }
}
resource "google_compute_firewall" "services" {
  name                    = "${var.name}-journal-services"
  network                 = google_compute_network.net.id
  source_ranges           = [google_compute_subnetwork.run.ip_cidr_range]
  target_service_accounts = [google_service_account.vm.email]
  allow {
    protocol = "tcp"
    ports    = local.full ? ["8080", "8090"] : ["8080"]
  }
}
resource "google_compute_instance" "journal" {
  name         = "${var.name}-journal"
  zone         = var.zone
  machine_type = var.machine_type
  boot_disk {
    initialize_params {
      image = "projects/ubuntu-os-cloud/global/images/family/ubuntu-2404-lts-amd64"
      size  = 25
      type  = "pd-balanced"
    }
  }
  attached_disk {
    source      = google_compute_disk.journal.id
    device_name = "bitbay-journal"
  }
  network_interface {
    subnetwork = google_compute_subnetwork.vm.id
    network_ip = google_compute_address.vm.address
  }
  service_account {
    email  = google_service_account.vm.email
    scopes = ["cloud-platform"]
  }
  shielded_instance_config { enable_secure_boot = true }
  metadata = { "user-data" = local.guest, "enable-oslogin" = "TRUE", "block-project-ssh-keys" = "TRUE" }
  lifecycle { replace_triggered_by = [terraform_data.configuration] }
  depends_on = [google_compute_router_nat.nat, google_secret_manager_secret_iam_member.vm, google_artifact_registry_repository_iam_member.pull, google_storage_bucket_iam_member.fleet]
}

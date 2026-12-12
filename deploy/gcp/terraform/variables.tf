variable "project_id" {
  type        = string
  description = "Billed project used for the bootstrap root."
}
variable "region" {
  type    = string
  default = "us-central1"
}
variable "zone" {
  type    = string
  default = "us-central1-a"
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
variable "images" {
  type        = object({ proxy = string, gateway = string, app = optional(string) })
  description = "Linux/amd64 image URIs with sha256 digests, emitted by publish-images.sh."
  validation {
    condition     = alltrue([for uri in compact([var.images.proxy, var.images.gateway, var.images.app]) : can(regex("^[a-z0-9-]+-docker\\.pkg\\.dev/[a-z0-9-]+/[a-z0-9-]+/[a-z0-9-]+@sha256:[a-f0-9]{64}$", uri))])
    error_message = "Pin every image to an Artifact Registry sha256 digest."
  }
}
variable "r2_account_id" {
  type = string
  validation {
    condition     = can(regex("^[a-f0-9]{32}$", var.r2_account_id))
    error_message = "Set the 32-character Cloudflare R2 account ID."
  }
}
variable "trace_bucket" {
  type        = string
  description = "Existing R2 bucket for append manifests and segments."
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.trace_bucket))
    error_message = "Enter a valid R2 bucket name."
  }
}
variable "archive_prefix" {
  type        = string
  default     = "bitbay-run-logs-v1"
  description = "Exclusive append archive prefix. Keep stable for the lifetime of this journal."
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,63}$", var.archive_prefix))
    error_message = "Use a single lowercase archive prefix."
  }
}
variable "git_bucket" {
  type        = string
  default     = null
  description = "Full mode. Existing R2 bucket for Bitbay Git, auth, artifacts and workspace state."
}
variable "objgit" {
  type        = object({ origin = string, workspace = optional(string, "") })
  default     = null
  description = "Full mode. Private ObjGit HTTPS origin and optional workspace ID. Requires the objgit-token secret."
  validation {
    condition     = var.objgit == null ? true : can(regex("^https://[A-Za-z0-9.-]+$", var.objgit.origin))
    error_message = "Supply an HTTPS ObjGit origin without credentials, port or path."
  }
}
variable "public_origin" {
  type        = string
  default     = null
  description = "Optional canonical HTTPS origin when a custom domain or forwarding Worker is configured."
  validation {
    condition     = var.public_origin == null ? true : can(regex("^https://[A-Za-z0-9.-]+$", var.public_origin))
    error_message = "Supply an HTTPS origin without a port, path or trailing slash."
  }
}
variable "mail_from" {
  type        = string
  default     = null
  description = "Full mode. Verified sender in the Resend account."
}
variable "vertex_model" {
  type        = string
  default     = "gemini-2.5-flash"
  description = "Gemini generateContent model enabled for your project and chosen Vertex location."
}
variable "vertex_location" {
  type    = string
  default = "global"
}
variable "machine_type" {
  type    = string
  default = "e2-standard-2"
}
variable "journal_gb" {
  type    = number
  default = 30
  validation {
    condition     = var.journal_gb >= 10
    error_message = "Allocate at least 10 GiB for the persistent journal."
  }
}
variable "secret_version" {
  type        = string
  default     = "latest"
  description = "Secret Manager version or alias common to the configured secrets."
  validation {
    condition     = can(regex("^[A-Za-z0-9_-]+$", var.secret_version))
    error_message = "Use a Secret Manager version or alias."
  }
}

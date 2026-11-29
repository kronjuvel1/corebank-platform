terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
    local = {
      source  = "hashicorp/local"
      version = "~> 2.5"
    }
  }

  # State is local for a one-person showcase. For a team, move it to S3 with locking:
  # backend "s3" {
  #   bucket       = "your-tf-state-bucket"
  #   key          = "corebank/terraform.tfstate"
  #   region       = "ap-southeast-1"
  #   use_lockfile = true
  # }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "corebank-platform"
      ManagedBy = "terraform"
      Owner     = var.owner
    }
  }
}

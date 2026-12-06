import { Module } from '@nestjs/common';
import { HttpClientService } from '../common/http-client.service';
import { AiService } from './ai.service';
import { ClassifierService } from './classifier.service';
import { ContentService } from './content.service';
import { EmailBuilderService } from './email-builder.service';
import { FeedFetcher } from './fetchers/feed.fetcher';
import { ItemFetcherService } from './fetchers/item-fetcher.service';
import { JsonFetcher } from './fetchers/json.fetcher';
import { ListingFetcher } from './fetchers/listing.fetcher';
import { MailerService } from './mailer.service';
import { MonitorService } from './monitor.service';
import { PdfService } from './pdf.service';
import { StateService } from './state.service';

@Module({
  providers: [
    HttpClientService,
    FeedFetcher,
    ListingFetcher,
    JsonFetcher,
    ItemFetcherService,
    ClassifierService,
    PdfService,
    ContentService,
    AiService,
    EmailBuilderService,
    MailerService,
    StateService,
    MonitorService,
  ],
  exports: [
    MonitorService,
    StateService,
    ItemFetcherService,
    ClassifierService,
    ContentService,
    AiService,
    EmailBuilderService,
  ],
})
export class MonitorModule {}

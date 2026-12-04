import z from "zod";





export const BrandingSchema = z.strictObject({
     tenantId: z.string().trim().min(2).max(120),
     displayName: z.string().trim().min(2).max(20),
     logoUrl: z.string().trim().min(2).max(200).nullable(),
     primaryColor: z.string().trim().min(2).max(20),
      secondaryColor: z.string().trim().min(2).max(20),
       footerText : z.string().trim().min(2).max(20),
       subjectPrefix: z.string().trim().min(2).max(20),

})


export type BrandingDto = z.infer<typeof BrandingSchema>;